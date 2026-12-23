"""BYOK Nano Banana / Gemini Image Generation REST extractor for single-image layer splitting."""

from __future__ import annotations

import base64
from io import BytesIO
import json
from pathlib import Path
from typing import Any
import urllib.error
import urllib.request

from PIL import Image

from core.extractors.base import DEFAULT_GEMINI_MODEL, ExtractionError, ExtractionJob, floodfill_white_bg_to_rgba
from core.portrait_tools import cmd_crop_head, cmd_paste_crop
from core.rig_io import read_json, write_json
from core.task_import import get_task_setup, suggest_portrait_blueprint, suggest_rig_blueprint, suggest_scene_config


GEMINI_MODELS = [
    {"id": "gemini-2.5-flash-image", "label": "Gemini 2.5 Flash Image (Nano Banana · Fast)"},
    {"id": "gemini-3-pro-image-preview", "label": "Gemini 3 Pro Image Preview (High Fidelity)"},
]

# Curated Recipe A portrait extraction plans.
PORTRAIT_PART_DEFS: dict[str, dict[str, Any]] = {
    "back_hair": {
        "file": "back_hair.png",
        "scope": "full",
        "desc": "ONLY the back hair behind the head, neck, and shoulders (inpaint the center behind the head cleanly)",
    },
    "body_torso": {
        "file": "body_torso.png",
        "scope": "full",
        "desc": "ONLY the neck, torso, clothing, and lower body WITHOUT the head, face, hair, or movable arms (cleanly inpaint the neck/collar where the head and hair overlap)",
    },
    "arm_R": {
        "file": "arm_R.png",
        "scope": "full",
        "desc": "ONLY the character's RIGHT arm/sleeve/hand (viewer's LEFT side), cleanly inpainting the shoulder joint",
    },
    "arm_L": {
        "file": "arm_L.png",
        "scope": "full",
        "desc": "ONLY the character's LEFT arm/sleeve/hand (viewer's RIGHT side), cleanly inpainting the shoulder joint",
    },
    "face_base": {
        "file": "face_base.png",
        "scope": "head",
        "desc": "ONLY the bare face skin, ears, jaw, nose, and shading WITHOUT eyes, pupils, eyelashes, eyebrows, mouth, or front bangs (smoothly inpaint skin where eyes, brows, mouth, and bangs sat)",
    },
    "eye_R_sclera": {
        "file": "eye_R_sclera.png",
        "scope": "face",
        "desc": "ONLY the white sclera (eyeball white) of the character's RIGHT eye (viewer's LEFT), without iris, pupil, or eyelashes",
    },
    "eye_L_sclera": {
        "file": "eye_L_sclera.png",
        "scope": "face",
        "desc": "ONLY the white sclera (eyeball white) of the character's LEFT eye (viewer's RIGHT), without iris, pupil, or eyelashes",
    },
    "eye_R_iris": {
        "file": "eye_R_iris.png",
        "scope": "face",
        "desc": "ONLY the colored iris, pupil, and eye highlights of the character's RIGHT eye (viewer's LEFT) as a complete oval without lashes or skin",
    },
    "eye_L_iris": {
        "file": "eye_L_iris.png",
        "scope": "face",
        "desc": "ONLY the colored iris, pupil, and eye highlights of the character's LEFT eye (viewer's RIGHT) as a complete oval without lashes or skin",
    },
    "eye_R_lashes": {
        "file": "eye_R_lashes.png",
        "scope": "face",
        "desc": "ONLY the upper and lower eyelashes/eyelid line of the character's RIGHT eye (viewer's LEFT), open pose, without iris or sclera",
    },
    "eye_L_lashes": {
        "file": "eye_L_lashes.png",
        "scope": "face",
        "desc": "ONLY the upper and lower eyelashes/eyelid line of the character's LEFT eye (viewer's RIGHT), open pose, without iris or sclera",
    },
    "eye_R_closed": {
        "file": "eye_R_closed.png",
        "scope": "face",
        "desc": "ONLY the closed smiling/gentle eyelash arc of the character's RIGHT eye (viewer's LEFT) in the exact same eye position, matching the lineart style",
    },
    "eye_L_closed": {
        "file": "eye_L_closed.png",
        "scope": "face",
        "desc": "ONLY the closed smiling/gentle eyelash arc of the character's LEFT eye (viewer's RIGHT) in the exact same eye position, matching the lineart style",
    },
    "brow_R": {
        "file": "brow_R.png",
        "scope": "face",
        "desc": "ONLY the character's RIGHT eyebrow (viewer's LEFT)",
    },
    "brow_L": {
        "file": "brow_L.png",
        "scope": "face",
        "desc": "ONLY the character's LEFT eyebrow (viewer's RIGHT)",
    },
    "mouth": {
        "file": "mouth.png",
        "scope": "face",
        "desc": "ONLY the character's resting/closed mouth and lips",
    },
    "mouth_open": {
        "file": "mouth_open.png",
        "scope": "face",
        "desc": "ONLY the character's open speaking/smiling mouth (same upper-lip anchor position, showing natural anime mouth interior and subtle tongue/teeth matching the art style)",
    },
    "hair_bangs": {
        "file": "hair_bangs.png",
        "scope": "head",
        "desc": "ONLY the front hair bangs, side locks, and headwear in front of the face",
    },
}

PORTRAIT_PRESETS: dict[str, list[str]] = {
    "starter": [
        "back_hair",
        "body_torso",
        "face_base",
        "eye_R_sclera",
        "eye_L_sclera",
        "eye_R_iris",
        "eye_L_iris",
        "eye_R_lashes",
        "eye_L_lashes",
        "mouth",
        "mouth_open",
        "hair_bangs",
    ],
    "full": [
        "back_hair",
        "body_torso",
        "arm_R",
        "arm_L",
        "face_base",
        "eye_R_sclera",
        "eye_L_sclera",
        "eye_R_iris",
        "eye_L_iris",
        "eye_R_lashes",
        "eye_L_lashes",
        "eye_R_closed",
        "eye_L_closed",
        "brow_R",
        "brow_L",
        "mouth",
        "mouth_open",
        "hair_bangs",
    ],
}


def _image_to_b64_png(im: Image.Image) -> str:
    # Flatten RGBA onto pure white so reference images have clean contrast without black fringe.
    rgba = im.convert("RGBA")
    bg = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
    flat = Image.alpha_composite(bg, rgba).convert("RGB")
    buf = BytesIO()
    flat.save(buf, format="PNG")
    return base64.b64encode(buf.getvalue()).decode("ascii")


def call_gemini_image_edit(
    *,
    api_key: str,
    model: str,
    prompt: str,
    ref_image: Image.Image,
    aspect_ratio: str | None = None,
    timeout: int = 120,
) -> Image.Image:
    """Send an image-editing request to the Gemini REST API and return the generated PIL Image."""
    if not api_key:
        raise ExtractionError("Missing Gemini API key. Enter your key in AI Auto-Split settings.")

    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
    gen_cfg: dict[str, Any] = {"responseModalities": ["IMAGE", "TEXT"]}
    if aspect_ratio:
        gen_cfg["imageConfig"] = {"aspectRatio": aspect_ratio}

    payload = {
        "contents": [
            {
                "role": "user",
                "parts": [
                    {
                        "inlineData": {
                            "mimeType": "image/png",
                            "data": _image_to_b64_png(ref_image),
                        }
                    },
                    {"text": prompt},
                ],
            }
        ],
        "generationConfig": gen_cfg,
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "x-goog-api-key": api_key,
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")[:600]
        raise ExtractionError(f"Gemini API HTTP {exc.code}: {body}") from exc
    except urllib.error.URLError as exc:
        raise ExtractionError(f"Gemini API network error: {exc.reason}") from exc

    for cand in data.get("candidates") or []:
        parts = (cand.get("content") or {}).get("parts") or []
        for part in parts:
            inline = part.get("inlineData") or part.get("inline_data")
            if inline and inline.get("data"):
                raw = base64.b64decode(inline["data"])
                return Image.open(BytesIO(raw)).convert("RGBA")

    text_notes = [
        p.get("text", "")
        for c in (data.get("candidates") or [])
        for p in ((c.get("content") or {}).get("parts") or [])
        if p.get("text")
    ]
    detail = " ".join(text_notes).strip()[:300] or json.dumps(data)[:300]
    raise ExtractionError(f"Gemini API returned no image: {detail}")


def _build_white_bg_prompt(part_desc: str, *, extra_note: str = "") -> str:
    return (
        f"From the reference image, extract {part_desc}. "
        "Place the extracted part on a 100% flat, uniform, pure solid white (#FFFFFF) background with ZERO shadows, "
        "ZERO gradients, ZERO checkerboard, and ZERO other parts. "
        "Strictly preserve 100% of the exact pixel coordinates, scale, framing, perspective, colors, and ink lineart "
        "from the reference image—do not crop, zoom, shift, rotate, or redesign anything. "
        f"{extra_note}".strip()
    )


def _run_portrait_gemini(
    task: Path,
    meta: dict[str, Any],
    job: ExtractionJob,
    *,
    api_key: str,
    model: str,
    preset: str = "starter",
    only_parts: list[str] | None = None,
    call_fn=call_gemini_image_edit,
) -> dict[str, Any]:
    master_path = task / "original_clean.png"
    if not master_path.is_file():
        raise ExtractionError("Missing original_clean.png master image.")

    master = Image.open(master_path).convert("RGBA")
    job.update(progress=0.04, message="Preparing head and face reference crops…")
    cmd_crop_head(task)

    head_ref = Image.open(task / "raw_crops" / "ref_head_orig.png").convert("RGBA")
    face_ref = Image.open(task / "raw_crops" / "ref_face_orig.png").convert("RGBA")
    aspect = str(meta.get("aspect_ratio") or "") or None

    if only_parts:
        part_ids = [p for p in only_parts if p in PORTRAIT_PART_DEFS]
        if not part_ids:
            raise ExtractionError(f"No recognized portrait parts in: {only_parts}")
    else:
        part_ids = list(PORTRAIT_PRESETS.get(preset, PORTRAIT_PRESETS["starter"]))

    layers_dir = task / "layers"
    layers_dir.mkdir(parents=True, exist_ok=True)
    tmp_dir = task / "stage0" / "gemini_raw"
    tmp_dir.mkdir(parents=True, exist_ok=True)

    total = len(part_ids)
    generated_files: list[str] = []
    for idx, pid in enumerate(part_ids, start=1):
        if job.cancelled():
            raise ExtractionError("Cancelled")
        spec = PORTRAIT_PART_DEFS[pid]
        scope = spec["scope"]
        ref_im = master if scope == "full" else (head_ref if scope == "head" else face_ref)
        req_aspect = aspect if scope == "full" else "1:1"
        job.update(
            step=idx,
            total_steps=total,
            progress=0.06 + 0.88 * ((idx - 1) / max(1, total)),
            message=f"[{idx}/{total}] Extracting {pid} via {model}…",
        )
        prompt = _build_white_bg_prompt(spec["desc"])
        raw_out = call_fn(api_key=api_key, model=model, prompt=prompt, ref_image=ref_im, aspect_ratio=req_aspect)
        cleaned = floodfill_white_bg_to_rgba(raw_out)

        out_path = layers_dir / spec["file"]
        if scope == "full":
            if cleaned.size != master.size:
                cleaned = cleaned.resize(master.size, Image.Resampling.LANCZOS)
            cleaned.save(out_path, format="PNG")
        else:
            raw_crop_path = tmp_dir / f"{pid}_crop.png"
            cleaned.save(raw_crop_path, format="PNG")
            box_key = "head_box" if scope == "head" else "face_box"
            cmd_paste_crop(task, raw_crop_path, box_key, out_path, preserve_hd=True)
        generated_files.append(spec["file"])

    setup = get_task_setup(task)
    # Only regenerate blueprint automatically on full runs (preserve user edits on single-part retries).
    if not only_parts or not (task / "rig_blueprint.json").is_file():
        bp = suggest_portrait_blueprint(
            [row["file"] for row in setup["layers"]],
            meta.get("asset_id", task.name),
            meta.get("title", task.name),
        )
        write_json(task / "rig_blueprint.json", bp)

    job.update(progress=1.0, step=total, total_steps=total, message=f"Extracted {len(generated_files)} portrait layers.")
    return {"extracted": generated_files, "count": len(generated_files)}


def _run_scene_gemini(
    task: Path,
    meta: dict[str, Any],
    job: ExtractionJob,
    *,
    api_key: str,
    model: str,
    layer_count: int = 4,
    call_fn=call_gemini_image_edit,
) -> dict[str, Any]:
    master = Image.open(task / "original_clean.png").convert("RGBA")
    aspect = str(meta.get("aspect_ratio") or "") or None
    n = max(2, min(6, int(layer_count)))

    depth_plans: list[tuple[str, str, bool]] = [
        ("01_far_background.png", "ONLY the farthest distant sky, horizon, and background vista—completely remove all midground and foreground objects and naturally inpaint the hidden background behind them", False),
        ("02_mid_background.png", "ONLY the distant midground architecture, terrain, or trees (excluding the far sky and foreground elements)", True),
        ("03_mid_foreground.png", "ONLY the main mid-foreground structures, walls, windows, or props", True),
        ("04_near_foreground.png", "ONLY the closest foreground framing elements (curtains, furniture, pillars, foliage, or railings nearest the camera)", True),
        ("05_ultra_near.png", "ONLY the extreme close-up foreground silhouettes/edges right next to the camera", True),
        ("06_overlay_accents.png", "ONLY hanging foreground accents or lighting fixtures in front of everything else", True),
    ][:n]

    layers_dir = task / "layers"
    layers_dir.mkdir(parents=True, exist_ok=True)
    generated_files: list[str] = []

    for idx, (fname, desc, transparent) in enumerate(depth_plans, start=1):
        if job.cancelled():
            raise ExtractionError("Cancelled")
        job.update(
            step=idx,
            total_steps=n,
            progress=0.05 + 0.9 * ((idx - 1) / n),
            message=f"[{idx}/{n}] Extracting depth layer {fname}…",
        )
        if transparent:
            prompt = _build_white_bg_prompt(desc)
        else:
            prompt = (
                f"From the reference image, paint {desc}. "
                "Keep the entire canvas filled edge-to-edge with exact matching lighting, perspective, brushwork, and coordinates."
            )
        raw_out = call_fn(api_key=api_key, model=model, prompt=prompt, ref_image=master, aspect_ratio=aspect)
        processed = floodfill_white_bg_to_rgba(raw_out) if transparent else raw_out.convert("RGBA")
        if processed.size != master.size:
            processed = processed.resize(master.size, Image.Resampling.LANCZOS)
        processed.save(layers_dir / fname, format="PNG")
        generated_files.append(fname)

    cfg = suggest_scene_config(generated_files, master.width, master.height, meta.get("asset_id", task.name))
    write_json(task / "scene_config.json", cfg)
    job.update(progress=1.0, step=n, total_steps=n, message=f"Extracted {n} 2.5D depth layers.")
    return {"extracted": generated_files, "count": len(generated_files)}


def _run_rig_gemini(
    task: Path,
    meta: dict[str, Any],
    job: ExtractionJob,
    *,
    api_key: str,
    model: str,
    call_fn=call_gemini_image_edit,
) -> dict[str, Any]:
    master = Image.open(task / "original_clean.png").convert("RGBA")
    aspect = str(meta.get("aspect_ratio") or "") or None
    rig_parts = [
        ("01_torso.png", "ONLY the character's main torso/body without head, arms, or legs (inpaint joint areas for clean overlap)"),
        ("02_head.png", "ONLY the character's head/helmet with a small neck overlap"),
        ("03_arm_r.png", "ONLY the character's right arm (viewer's left) with a rounded shoulder overlap"),
        ("04_arm_l.png", "ONLY the character's left arm (viewer's right) with a rounded shoulder overlap"),
        ("05_leg_r.png", "ONLY the character's right leg (viewer's left) with a rounded hip overlap"),
        ("06_leg_l.png", "ONLY the character's left leg (viewer's right) with a rounded hip overlap"),
    ]
    layers_dir = task / "layers"
    layers_dir.mkdir(parents=True, exist_ok=True)
    generated: list[str] = []
    total = len(rig_parts)
    for idx, (fname, desc) in enumerate(rig_parts, start=1):
        if job.cancelled():
            raise ExtractionError("Cancelled")
        job.update(step=idx, total_steps=total, progress=0.05 + 0.9 * ((idx - 1) / total), message=f"[{idx}/{total}] Extracting {fname}…")
        raw_out = call_fn(api_key=api_key, model=model, prompt=_build_white_bg_prompt(desc), ref_image=master, aspect_ratio=aspect)
        cleaned = floodfill_white_bg_to_rgba(raw_out)
        if cleaned.size != master.size:
            cleaned = cleaned.resize(master.size, Image.Resampling.LANCZOS)
        cleaned.save(layers_dir / fname, format="PNG")
        generated.append(fname)

    bp = suggest_rig_blueprint(generated, meta.get("asset_id", task.name))
    write_json(task / "blueprint.json", bp)
    job.update(progress=1.0, step=total, total_steps=total, message=f"Extracted {len(generated)} rig parts.")
    return {"extracted": generated, "count": len(generated)}


def run_gemini_extraction(
    task: Path,
    job: ExtractionJob,
    *,
    api_key: str,
    model: str = DEFAULT_GEMINI_MODEL,
    preset: str = "starter",
    layer_count: int = 4,
    only_parts: list[str] | None = None,
    call_fn=call_gemini_image_edit,
) -> dict[str, Any]:
    meta = read_json(task / "task_meta.json")
    recipe = meta["recipe"]
    if recipe == "recipe_a":
        return _run_portrait_gemini(
            task, meta, job, api_key=api_key, model=model, preset=preset, only_parts=only_parts, call_fn=call_fn
        )
    if recipe == "recipe_c":
        return _run_scene_gemini(
            task, meta, job, api_key=api_key, model=model, layer_count=layer_count, call_fn=call_fn
        )
    return _run_rig_gemini(task, meta, job, api_key=api_key, model=model, call_fn=call_fn)
