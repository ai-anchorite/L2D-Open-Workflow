"""Local ComfyUI REST client & workflow runners for See-through (anime L2D) and Qwen-Image-Layered."""

from __future__ import annotations

from io import BytesIO
import json
from pathlib import Path
import time
from typing import Any
import urllib.error
import urllib.parse
import urllib.request
import uuid

from PIL import Image

from core.extractors.base import DEFAULT_COMFYUI_URL, ExtractionError, ExtractionJob
from core.rig_io import read_json, write_json
from core.task_import import (
    extract_psd_to_task,
    get_task_setup,
    suggest_portrait_blueprint,
    suggest_rig_blueprint,
    suggest_scene_config,
)


def _http_json(url: str, *, method: str = "GET", payload: dict[str, Any] | None = None, timeout: int = 15) -> Any:
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {"Content-Type": "application/json"} if data is not None else {}
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _upload_image(base_url: str, image_path: Path, filename: str) -> str:
    boundary = "----L2DComfyBoundary" + uuid.uuid4().hex[:12]
    raw = image_path.read_bytes()
    body = (
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="image"; filename="{filename}"\r\n'
        f"Content-Type: image/png\r\n\r\n"
    ).encode("utf-8") + raw + f"\r\n--{boundary}\r\nContent-Disposition: form-data; name=\"overwrite\"\r\n\r\ntrue\r\n--{boundary}--\r\n".encode("utf-8")

    req = urllib.request.Request(
        f"{base_url}/upload/image",
        data=body,
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        info = json.loads(resp.read().decode("utf-8"))
    return str(info.get("name") or filename)


def _list_input_choices(node_info: dict[str, Any], input_name: str) -> list[str]:
    required = (node_info.get("input") or {}).get("required") or {}
    optional = (node_info.get("input") or {}).get("optional") or {}
    spec = required.get(input_name) or optional.get(input_name)
    if isinstance(spec, list) and spec and isinstance(spec[0], list):
        return [str(x) for x in spec[0]]
    return []


def probe_comfyui(base_url: str = DEFAULT_COMFYUI_URL, timeout: int = 5) -> dict[str, Any]:
    """Check ComfyUI reachability and detect installed layer-splitting nodes & models."""
    url = (base_url or DEFAULT_COMFYUI_URL).strip().rstrip("/")
    result: dict[str, Any] = {
        "url": url,
        "reachable": False,
        "device": "",
        "workflows": {
            "seethrough": False,
            "qwen_layered": False,
            "rmbg": False,
        },
        "models": {
            "qwen_unet": [],
            "qwen_clip": [],
            "qwen_vae": [],
        },
        "error": "",
    }
    try:
        stats = _http_json(f"{url}/system_stats", timeout=timeout)
        devices = stats.get("devices") or []
        if devices:
            result["device"] = str(devices[0].get("name") or devices[0].get("type") or "")
        result["reachable"] = True
    except Exception as exc:
        result["error"] = str(exc)
        return result

    def _has_node(name: str) -> dict[str, Any] | None:
        try:
            info = _http_json(f"{url}/object_info/{urllib.parse.quote(name)}", timeout=timeout)
            return info.get(name) if isinstance(info, dict) else None
        except Exception:
            return None

    st_load = _has_node("SeeThrough_LoadLayerDiffModel")
    st_gen = _has_node("SeeThrough_GenerateLayers")
    result["workflows"]["seethrough"] = bool(st_load and st_gen)

    qwen_latent = _has_node("EmptyQwenImageLayeredLatentImage")
    if qwen_latent:
        unet_node = _has_node("UNETLoader") or {}
        gguf_node = _has_node("UnetLoaderGGUF") or {}
        clip_node = _has_node("CLIPLoader") or {}
        vae_node = _has_node("VAELoader") or {}
        unets = _list_input_choices(unet_node, "unet_name") + _list_input_choices(gguf_node, "unet_name")
        clips = _list_input_choices(clip_node, "clip_name")
        vaes = _list_input_choices(vae_node, "vae_name")
        q_unets = [m for m in unets if "qwen" in m.lower() and "layer" in m.lower()]
        q_clips = [m for m in clips if "qwen" in m.lower()]
        q_vaes = [m for m in vaes if "qwen" in m.lower()]
        result["models"]["qwen_unet"] = q_unets
        result["models"]["qwen_clip"] = q_clips
        result["models"]["qwen_vae"] = q_vaes
        result["workflows"]["qwen_layered"] = True

    result["workflows"]["rmbg"] = bool(_has_node("RMBG") or _has_node("AILab_RMBG"))
    return result


def _build_seethrough_prompt(uploaded_name: str, *, resolution: int = 1280, steps: int = 30, seed: int = 42, tblr_split: bool = True) -> dict[str, Any]:
    return {
        "1": {"class_type": "LoadImage", "inputs": {"image": uploaded_name}},
        "2": {"class_type": "SeeThrough_LoadLayerDiffModel", "inputs": {}},
        "3": {"class_type": "SeeThrough_LoadDepthModel", "inputs": {}},
        "4": {
            "class_type": "SeeThrough_GenerateLayers",
            "inputs": {
                "image": ["1", 0],
                "layerdiff_model": ["2", 0],
                "seed": int(seed),
                "resolution": int(resolution),
                "num_inference_steps": int(steps),
                "tblr_split": bool(tblr_split),
            },
        },
        "5": {
            "class_type": "SeeThrough_GenerateDepth",
            "inputs": {
                "layers": ["4", 0],
                "depth_model": ["3", 0],
                "seed": int(seed),
            },
        },
        "6": {
            "class_type": "SeeThrough_PostProcess",
            "inputs": {
                "layers": ["4", 0],
                "depth": ["5", 0],
            },
        },
        "7": {
            "class_type": "SeeThrough_PartsToLayers",
            "inputs": {
                "parts": ["6", 0],
            },
        },
        "8": {
            "class_type": "SaveImage",
            "inputs": {
                "images": ["7", 0],
                "filename_prefix": "l2d_seethrough",
            },
        },
    }


def _build_qwen_layered_prompt(
    uploaded_name: str,
    *,
    width: int,
    height: int,
    layers: int,
    steps: int,
    seed: int,
    unet_name: str,
    clip_name: str,
    vae_name: str,
) -> dict[str, Any]:
    use_gguf = unet_name.lower().endswith(".gguf")
    # Snap dimensions to multiples of 16 while capping max side at 1024 for VRAM safety.
    scale = min(1.0, 1024.0 / max(width, height, 1))
    w = max(256, (int(round(width * scale)) // 16) * 16)
    h = max(256, (int(round(height * scale)) // 16) * 16)
    unet_node: dict[str, Any] = (
        {"class_type": "UnetLoaderGGUF", "inputs": {"unet_name": unet_name}}
        if use_gguf
        else {"class_type": "UNETLoader", "inputs": {"unet_name": unet_name, "weight_dtype": "default"}}
    )
    return {
        "1": {"class_type": "LoadImage", "inputs": {"image": uploaded_name}},
        "2": unet_node,
        "3": {"class_type": "CLIPLoader", "inputs": {"clip_name": clip_name, "type": "qwen_image"}},
        "4": {"class_type": "VAELoader", "inputs": {"vae_name": vae_name}},
        "5": {
            "class_type": "EmptyQwenImageLayeredLatentImage",
            "inputs": {"width": w, "height": h, "layers": int(layers), "batch_size": 1},
        },
        "6": {"class_type": "VAEEncode", "inputs": {"pixels": ["1", 0], "vae": ["4", 0]}},
        "7": {"class_type": "CLIPTextEncode", "inputs": {"text": "", "clip": ["3", 0]}},
        "8": {"class_type": "CLIPTextEncode", "inputs": {"text": "", "clip": ["3", 0]}},
        "9": {
            "class_type": "ReferenceLatent",
            "inputs": {"conditioning": ["7", 0], "latent": ["6", 0]},
        },
        "10": {
            "class_type": "KSampler",
            "inputs": {
                "model": ["2", 0],
                "positive": ["9", 0],
                "negative": ["8", 0],
                "latent_image": ["5", 0],
                "seed": int(seed),
                "steps": int(steps),
                "cfg": 4.0,
                "sampler_name": "euler",
                "scheduler": "simple",
                "denoise": 1.0,
            },
        },
        "11": {"class_type": "VAEDecode", "inputs": {"samples": ["10", 0], "vae": ["4", 0]}},
        "12": {
            "class_type": "SaveImage",
            "inputs": {"images": ["11", 0], "filename_prefix": "l2d_qwen_layered"},
        },
    }


def _poll_comfyui_prompt(base_url: str, prompt_id: str, job: ExtractionJob, timeout: int = 900) -> dict[str, Any]:
    deadline = time.time() + timeout
    while time.time() < deadline:
        if job.cancelled():
            try:
                _http_json(f"{base_url}/interrupt", method="POST", payload={})
            except Exception:
                pass
            raise ExtractionError("Cancelled")
        hist = _http_json(f"{base_url}/history/{urllib.parse.quote(prompt_id)}", timeout=15)
        if prompt_id in hist:
            entry = hist[prompt_id]
            status = entry.get("status") or {}
            if status.get("status_str") == "error":
                raise ExtractionError(f"ComfyUI execution error: {json.dumps(status.get('messages') or status)[:400]}")
            if entry.get("outputs"):
                return entry["outputs"]
        time.sleep(1.0)
    raise ExtractionError(f"Timed out waiting for ComfyUI job {prompt_id}")


def _download_comfy_file(base_url: str, item: dict[str, Any]) -> bytes:
    params = urllib.parse.urlencode({
        "filename": item["filename"],
        "subfolder": item.get("subfolder", ""),
        "type": item.get("type", "output"),
    })
    with urllib.request.urlopen(f"{base_url}/view?{params}", timeout=60) as resp:
        return resp.read()


def run_comfyui_extraction(
    task: Path,
    job: ExtractionJob,
    *,
    comfyui_url: str = DEFAULT_COMFYUI_URL,
    workflow: str = "auto",
    layers: int = 4,
    resolution: int = 1280,
    steps: int = 30,
    seed: int = 42,
) -> dict[str, Any]:
    url = (comfyui_url or DEFAULT_COMFYUI_URL).strip().rstrip("/")
    meta = read_json(task / "task_meta.json")
    recipe = meta["recipe"]
    master_path = task / "original_clean.png"
    if not master_path.is_file():
        raise ExtractionError("Missing original_clean.png master image.")

    job.update(progress=0.05, message=f"Connecting to ComfyUI at {url}…")
    probe = probe_comfyui(url)
    if not probe["reachable"]:
        raise ExtractionError(
            f"Cannot reach ComfyUI at {url} ({probe['error']}). "
            "Start ComfyUI via Pinokio or enter a running ComfyUI URL."
        )

    chosen = workflow
    if chosen == "auto":
        if recipe == "recipe_a" and probe["workflows"]["seethrough"]:
            chosen = "seethrough"
        elif probe["workflows"]["qwen_layered"]:
            chosen = "qwen_layered"
        elif probe["workflows"]["seethrough"]:
            chosen = "seethrough"
        else:
            raise ExtractionError(
                "ComfyUI is reachable, but neither ComfyUI-See-through nor Qwen-Image-Layered nodes are installed. "
                "Run 'Install Local AI (ComfyUI)' in Pinokio."
            )

    master = Image.open(master_path).convert("RGBA")
    job.update(progress=0.12, message="Uploading master artwork to ComfyUI…")
    uploaded_name = _upload_image(url, master_path, f"l2d_{task.name}.png")

    if chosen == "seethrough":
        if not probe["workflows"]["seethrough"]:
            raise ExtractionError("ComfyUI-See-through custom nodes are not installed in this ComfyUI instance.")
        prompt_graph = _build_seethrough_prompt(uploaded_name, resolution=resolution, steps=steps, seed=seed)
    elif chosen == "qwen_layered":
        if not probe["workflows"]["qwen_layered"]:
            raise ExtractionError("Qwen-Image-Layered native node (EmptyQwenImageLayeredLatentImage) not found; update ComfyUI.")
        unets = probe["models"]["qwen_unet"]
        clips = probe["models"]["qwen_clip"]
        vaes = probe["models"]["qwen_vae"]
        if not unets or not clips or not vaes:
            raise ExtractionError(
                "Qwen-Image-Layered weights missing in ComfyUI models/ "
                "(need Qwen-Image-Layered diffusion model, Qwen 2.5 VL text encoder, and Qwen-Image VAE)."
            )
        prompt_graph = _build_qwen_layered_prompt(
            uploaded_name,
            width=master.width,
            height=master.height,
            layers=layers,
            steps=steps,
            seed=seed,
            unet_name=unets[0],
            clip_name=clips[0],
            vae_name=vaes[0],
        )
    else:
        raise ExtractionError(f"Unsupported ComfyUI workflow: {chosen}")

    job.update(progress=0.22, message=f"Queued {chosen} workflow on ComfyUI ({probe['device'] or 'local GPU'})…")
    queued = _http_json(f"{url}/prompt", method="POST", payload={"prompt": prompt_graph, "client_id": f"l2d-{job.id}"}, timeout=30)
    prompt_id = queued.get("prompt_id")
    if not prompt_id:
        raise ExtractionError(f"ComfyUI rejected prompt: {json.dumps(queued)[:400]}")

    outputs = _poll_comfyui_prompt(url, prompt_id, job)
    job.update(progress=0.82, message="Downloading extracted RGBA layers from ComfyUI…")

    layers_dir = task / "layers"
    layers_dir.mkdir(parents=True, exist_ok=True)
    saved_files: list[str] = []

    # Collect PSD or PNG outputs returned by the workflow.
    images_out: list[dict[str, Any]] = []
    psd_out: dict[str, Any] | None = None
    for node_out in outputs.values():
        if not isinstance(node_out, dict):
            continue
        for img_item in node_out.get("images") or []:
            if str(img_item.get("filename", "")).lower().endswith(".psd"):
                psd_out = img_item
            else:
                images_out.append(img_item)
        for psd_item in node_out.get("psds") or []:
            psd_out = psd_item

    if psd_out is not None:
        raw_psd = _download_comfy_file(url, psd_out)
        _, extracted = extract_psd_to_task(task, raw_psd)
        saved_files = [row["file"] for row in extracted]
    else:
        # Qwen-Image-Layered emits [composite, layer_1, ..., layer_N]; skip index 0 composite when N+1 images return.
        if chosen == "qwen_layered" and len(images_out) > 1:
            images_out = images_out[1:]
        for idx, item in enumerate(images_out, start=1):
            raw_bytes = _download_comfy_file(url, item)
            with Image.open(BytesIO(raw_bytes)) as im:
                rgba = im.convert("RGBA")
                if rgba.size != master.size:
                    rgba = rgba.resize(master.size, Image.Resampling.LANCZOS)
                fname = f"{idx:02d}_layer_{idx:02d}.png"
                rgba.save(layers_dir / fname, format="PNG")
                saved_files.append(fname)

    if not saved_files:
        raise ExtractionError("ComfyUI workflow completed but produced no layer images.")

    setup = get_task_setup(task)
    all_files = [row["file"] for row in setup["layers"]]
    if recipe == "recipe_a":
        write_json(task / "rig_blueprint.json", suggest_portrait_blueprint(all_files, meta.get("asset_id", task.name), meta.get("title", task.name)))
    elif recipe == "recipe_b":
        write_json(task / "blueprint.json", suggest_rig_blueprint(all_files, meta.get("asset_id", task.name)))
    else:
        write_json(task / "scene_config.json", suggest_scene_config(all_files, master.width, master.height, meta.get("asset_id", task.name)))

    job.update(progress=1.0, message=f"Imported {len(saved_files)} layers from ComfyUI ({chosen}).")
    return {"workflow": chosen, "extracted": saved_files, "count": len(saved_files)}
