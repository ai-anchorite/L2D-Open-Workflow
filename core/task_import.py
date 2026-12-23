"""In-browser task creation, layered PSD/PNG import, heuristic blueprint mapping, and 1-click build."""

from __future__ import annotations

import base64
from datetime import datetime
from io import BytesIO
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
from urllib.parse import quote

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from core.init_task import closest_aspect_ratio, detect_solid_border_crop, slugify
from core.mesh_builder import build_mesh_rig
from core.portrait_tools import cmd_pack_rig
from core.rig_io import atomic_bytes, read_json, write_json
from core.rig_project_builder import build_rig_project, validate_rig_project


RECIPES = ("recipe_a", "recipe_b", "recipe_c")

# Canonical Recipe A role templates ordered back-to-front by default z_index.
PORTRAIT_ROLES: list[dict] = [
    {"id": "back_hair", "z": 1, "group": "hair", "parent": "body", "mesh": [8, 12], "patterns": [r"back.?hair", r"hair.?back", r"rear.?hair", r"后发", r"後ろ?髪"]},
    {"id": "body_torso", "z": 2, "group": "body", "parent": "body", "mesh": [8, 12], "patterns": [r"body", r"torso", r"chest", r"dress", r"cloth", r"outfit", r"shirt", r"upper", r"躯干", r"身体", r"体"]},
    {"id": "apron_front", "z": 3, "group": "body", "parent": "body", "mesh": [6, 10], "patterns": [r"apron", r"skirt", r"ribbon", r"cape", r"cloak", r"围裙", r"裙"]},
    {"id": "arm_R", "z": 4, "group": "body", "parent": "body", "mesh": [1, 1], "patterns": [r"(arm|hand|sleeve).*(r|right)\b", r"\b(r|right).*(arm|hand|sleeve)", r"右(臂|手|袖)"]},
    {"id": "arm_L", "z": 5, "group": "body", "parent": "body", "mesh": [1, 1], "patterns": [r"(arm|hand|sleeve).*(l|left)\b", r"\b(l|left).*(arm|hand|sleeve)", r"左(臂|手|袖)"]},
    {"id": "earring_R", "z": 6, "group": "accessory", "parent": "head", "mesh": [4, 6], "patterns": [r"(earring|ear.?acc).*(r|right)", r"右耳饰"]},
    {"id": "earring_L", "z": 7, "group": "accessory", "parent": "head", "mesh": [4, 6], "patterns": [r"(earring|ear.?acc).*(l|left)", r"左耳饰"]},
    {"id": "face_base", "z": 8, "group": "head", "parent": "head", "mesh": [1, 1], "patterns": [r"face", r"head.?base", r"skin", r"脸", r"顔"]},
    {"id": "eye_R_sclera", "z": 9, "group": "face", "parent": "head", "mesh": [1, 1], "clip_children": True, "patterns": [r"(sclera|eye.?white|white.?eye).*(r|right)", r"(r|right).*(sclera|eye.?white)", r"右眼白", r"白目.*r"]},
    {"id": "eye_L_sclera", "z": 10, "group": "face", "parent": "head", "mesh": [1, 1], "clip_children": True, "patterns": [r"(sclera|eye.?white|white.?eye).*(l|left)", r"(l|left).*(sclera|eye.?white)", r"左眼白", r"白目.*l"]},
    {"id": "eye_R_iris", "z": 11, "group": "face", "parent": "head", "mesh": [1, 1], "clip_to": "eye_R_sclera", "patterns": [r"(iris|pupil|eyeball).*(r|right)", r"(r|right).*(iris|pupil|eyeball)", r"右(虹膜|瞳)", r"瞳.*r"]},
    {"id": "eye_L_iris", "z": 12, "group": "face", "parent": "head", "mesh": [1, 1], "clip_to": "eye_L_sclera", "patterns": [r"(iris|pupil|eyeball).*(l|left)", r"(l|left).*(iris|pupil|eyeball)", r"左(虹膜|瞳)", r"瞳.*l"]},
    {"id": "eye_R_lashes", "z": 13, "group": "face", "parent": "head", "mesh": [1, 1], "patterns": [r"(lash|eyelid|eye.?line).*(r|right)", r"(r|right).*(lash|eyelid)", r"右(睫|眼线|眼睑)"]},
    {"id": "eye_L_lashes", "z": 14, "group": "face", "parent": "head", "mesh": [1, 1], "patterns": [r"(lash|eyelid|eye.?line).*(l|left)", r"(l|left).*(lash|eyelid)", r"左(睫|眼线|眼睑)"]},
    {"id": "mouth", "z": 15, "group": "face", "parent": "head", "mesh": [1, 1], "pivot_mode": "upper_lip", "patterns": [r"^(\d+_)?mouth$", r"mouth.?closed", r"lips?", r"嘴", r"口"]},
    {"id": "brow_R", "z": 16, "group": "face", "parent": "head", "mesh": [1, 1], "patterns": [r"(brow|eyebrow).*(r|right)", r"(r|right).*(brow|eyebrow)", r"右眉"]},
    {"id": "brow_L", "z": 17, "group": "face", "parent": "head", "mesh": [1, 1], "patterns": [r"(brow|eyebrow).*(l|left)", r"(l|left).*(brow|eyebrow)", r"左眉"]},
    {"id": "hair_side_R", "z": 18, "group": "hair", "parent": "head", "mesh": [6, 10], "patterns": [r"(side.?hair|hair.?side).*(r|right)", r"右鬓"]},
    {"id": "hair_side_L", "z": 19, "group": "hair", "parent": "head", "mesh": [6, 10], "patterns": [r"(side.?hair|hair.?side).*(l|left)", r"左鬓"]},
    {"id": "hair_bangs", "z": 20, "group": "hair", "parent": "head", "mesh": [8, 10], "patterns": [r"bangs", r"front.?hair", r"hair.?front", r"fringe", r"刘海", r"前髪"]},
]

VARIANT_PATTERNS: list[tuple[str, str, list[str]]] = [
    ("eye_R_lashes", "closed", [r"eye.?r.*closed", r"r.?eye.*closed", r"closed.*eye.?r", r"右眼.*闭", r"闭.*右眼"]),
    ("eye_L_lashes", "closed", [r"eye.?l.*closed", r"l.?eye.*closed", r"closed.*eye.?l", r"左眼.*闭", r"闭.*左眼"]),
    ("mouth", "open", [r"mouth.*open", r"open.*mouth", r"张嘴", r"口.*開"]),
]


def _decode_b64(data_b64: str, max_bytes: int = 96 * 1024 * 1024) -> bytes:
    if not isinstance(data_b64, str) or not data_b64.strip():
        raise ValueError("Missing base64 payload")
    raw = data_b64.split(",", 1)[-1].strip()
    decoded = base64.b64decode(raw, validate=False)
    if not decoded or len(decoded) > max_bytes:
        raise ValueError("Uploaded file is empty or exceeds size limit")
    return decoded


def _safe_png_name(name: str, fallback: str) -> str:
    stem = Path(name or fallback).stem
    clean = re.sub(r"[^a-zA-Z0-9_\u4e00-\u9fff-]+", "_", stem).strip("_")
    clean = re.sub(r"_+", "_", clean) or fallback
    return f"{clean[:80]}.png"


def _unique_name(name: str, used: set[str]) -> str:
    if name not in used:
        used.add(name)
        return name
    stem = Path(name).stem
    suffix = Path(name).suffix or ".png"
    i = 2
    while f"{stem}_{i}{suffix}" in used:
        i += 1
    candidate = f"{stem}_{i}{suffix}"
    used.add(candidate)
    return candidate


def _fit_to_canvas(im: Image.Image, target_size: tuple[int, int]) -> Image.Image:
    rgba = im.convert("RGBA")
    if rgba.size == target_size:
        return rgba
    tw, th = target_size
    if rgba.width <= tw and rgba.height <= th:
        canvas = Image.new("RGBA", (tw, th), (0, 0, 0, 0))
        canvas.alpha_composite(rgba, (0, 0))
        return canvas
    return rgba.resize((tw, th), Image.Resampling.LANCZOS)


def _walk_psd_leaves(group) -> list:
    """Return visible leaf pixel layers in bottom-to-top stacking order."""
    leaves = []
    for layer in group:
        if not layer.is_visible():
            continue
        if layer.is_group():
            leaves.extend(_walk_psd_leaves(layer))
        else:
            leaves.append(layer)
    return leaves


def extract_psd_to_task(task: Path, psd_bytes: bytes) -> tuple[Image.Image, list[dict]]:
    """Extract composite master + full-canvas RGBA PNG layers from a PSD file."""
    try:
        from psd_tools import PSDImage
    except ImportError as exc:
        raise ValueError(
            "PSD import requires psd-tools. Run `uv pip install -r requirements.txt` and restart."
        ) from exc

    psd = PSDImage.open(BytesIO(psd_bytes))
    width, height = int(psd.width), int(psd.height)
    if width <= 0 or height <= 0:
        raise ValueError("Invalid PSD dimensions")

    atomic_bytes(task / "original_raw.psd", psd_bytes)
    composite = psd.composite()
    master = composite.convert("RGBA") if composite is not None else Image.new("RGBA", (width, height), (0, 0, 0, 0))
    if master.size != (width, height):
        master = master.resize((width, height), Image.Resampling.LANCZOS)

    layers_dir = task / "layers"
    layers_dir.mkdir(parents=True, exist_ok=True)
    used: set[str] = set()
    extracted: list[dict] = []

    leaves = _walk_psd_leaves(psd)
    for idx, layer in enumerate(leaves, start=1):
        try:
            rendered = layer.composite()
        except Exception:
            rendered = None
        if rendered is None:
            continue
        rendered = rendered.convert("RGBA")
        canvas = Image.new("RGBA", (width, height), (0, 0, 0, 0))
        offset = (int(layer.left), int(layer.top))
        canvas.alpha_composite(rendered, offset)
        if not canvas.getchannel("A").getbbox():
            continue
        raw_label = str(layer.name or f"layer_{idx:02d}").strip()
        filename = _unique_name(f"{idx:02d}_{_safe_png_name(raw_label, f'layer_{idx:02d}')}", used)
        canvas.save(layers_dir / filename, format="PNG")
        extracted.append({"file": filename, "label": raw_label, "z_order": idx - 1})

    if not extracted and master.getchannel("A").getbbox():
        filename = "01_base.png"
        master.save(layers_dir / filename, format="PNG")
        extracted.append({"file": filename, "label": "base", "z_order": 0})

    # Re-composite master from extracted layers if PSD had no pre-baked composite pixels.
    if not master.getchannel("A").getbbox() and extracted:
        rebuilt = Image.new("RGBA", (width, height), (0, 0, 0, 0))
        for item in extracted:
            with Image.open(layers_dir / item["file"]) as im:
                rebuilt.alpha_composite(im.convert("RGBA"))
        master = rebuilt

    master.save(task / "original_clean.png", format="PNG")
    return master, extracted


def _write_task_meta(task: Path, *, recipe: str, asset_id: str, title: str, master: Image.Image, raw_name: str, trimmed: bool = False, crop_box: list[int] | None = None) -> dict:
    arr = np.asarray(master.convert("RGBA"))
    alpha0_pct = round(float((arr[..., 3] == 0).mean() * 100.0), 2)
    semi_pct = round(float(((arr[..., 3] > 0) & (arr[..., 3] < 255)).mean() * 100.0), 2)
    meta = {
        "schema": "l2d_task/1.0",
        "created_at": datetime.now().isoformat(timespec="seconds"),
        "recipe": recipe,
        "asset_id": asset_id,
        "title": title,
        "original_raw": raw_name,
        "original_clean": "original_clean.png",
        "original_mode": master.mode,
        "original_size": [master.width, master.height],
        "clean_size": [master.width, master.height],
        "trimmed_border": trimmed,
        "crop_box": crop_box or [0, 0, master.width, master.height],
        "aspect_ratio": closest_aspect_ratio(master.width, master.height),
        "exact_ratio": round(master.width / max(master.height, 1), 4),
        "alpha0_pct": alpha0_pct,
        "semi_alpha_pct": semi_pct,
    }
    write_json(task / "task_meta.json", meta)
    return meta


def _match_variant(filename: str) -> tuple[str, str] | None:
    stem = Path(filename).stem.lower()
    for part_id, state, patterns in VARIANT_PATTERNS:
        if any(re.search(pat, stem, re.IGNORECASE) for pat in patterns):
            return part_id, state
    return None


def _match_portrait_role(filename: str) -> dict | None:
    stem = Path(filename).stem.lower()
    for role in PORTRAIT_ROLES:
        if any(re.search(pat, stem, re.IGNORECASE) for pat in role["patterns"]):
            return role
    return None


def suggest_portrait_blueprint(layer_files: list[str], character_id: str, label: str) -> dict:
    """Heuristically map uploaded/PSD layer filenames into a Recipe A rig_blueprint.json."""
    parts: list[dict] = []
    used_ids: set[str] = set()
    pending_variants: list[tuple[str, str, str]] = []

    for idx, fname in enumerate(layer_files):
        variant = _match_variant(fname)
        if variant is not None:
            pending_variants.append((variant[0], variant[1], fname))
            continue

        role = _match_portrait_role(fname)
        if role and role["id"] not in used_ids:
            pid = role["id"]
            used_ids.add(pid)
            row: dict = {
                "id": pid,
                "source_file": fname,
                "z_index": idx + 1,
                "group": role["group"],
                "parent": role["parent"],
                "mesh": list(role["mesh"]),
            }
            if role.get("clip_children"):
                row["clip_children"] = True
            if role.get("clip_to"):
                row["clip_to"] = role["clip_to"]
            if role.get("pivot_mode"):
                row["pivot_mode"] = role["pivot_mode"]
            parts.append(row)
        else:
            base_id = slugify(re.sub(r"^\d+_", "", Path(fname).stem)) or f"part_{idx + 1}"
            pid = base_id
            n = 2
            while pid in used_ids:
                pid = f"{base_id}_{n}"
                n += 1
            used_ids.add(pid)
            is_head = any(k in pid.lower() for k in ("head", "hair", "ear", "hat", "horn", "eye", "brow", "mouth", "cheek", "nose"))
            is_flex = any(k in pid.lower() for k in ("hair", "tail", "cape", "skirt", "ribbon", "cloth", "dress", "wing"))
            parts.append({
                "id": pid,
                "source_file": fname,
                "z_index": idx + 1,
                "group": "hair" if "hair" in pid.lower() else ("head" if is_head else "body"),
                "parent": "head" if is_head and "back_hair" not in pid.lower() else "body",
                "mesh": [6, 10] if is_flex else [1, 1],
            })

    by_id = {p["id"]: p for p in parts}
    # Attach detected expression variants if their host part exists; otherwise keep as parts.
    for host_id, state, fname in pending_variants:
        host = by_id.get(host_id)
        if host is not None:
            host.setdefault("variants", {})[state] = fname
        else:
            pid = slugify(re.sub(r"^\d+_", "", Path(fname).stem)) or f"variant_{len(parts) + 1}"
            while pid in used_ids:
                pid += "_v"
            used_ids.add(pid)
            parts.append({
                "id": pid,
                "source_file": fname,
                "z_index": len(parts) + 1,
                "group": "face",
                "parent": "head",
                "mesh": [1, 1],
            })

    # Drop clip_to references whose host sclera does not exist or has higher z_index.
    by_id = {p["id"]: p for p in parts}
    for p in parts:
        host_id = p.get("clip_to")
        if host_id:
            host = by_id.get(host_id)
            if not host or not host.get("clip_children") or host["z_index"] >= p["z_index"]:
                p.pop("clip_to", None)

    return {"character_id": character_id, "label": label, "parts": parts}


def suggest_rig_blueprint(layer_files: list[str], asset_id: str) -> dict:
    """Create a starter Recipe B blueprint.json with Root -> Body -> child bones."""
    parts: list[dict] = []
    bones: list[dict] = [{"id": "Root"}]
    used_parts: set[str] = set()
    used_bones: set[str] = {"Root"}

    for idx, fname in enumerate(layer_files):
        raw = slugify(re.sub(r"^\d+_", "", Path(fname).stem)) or f"part_{idx + 1}"
        pid = raw
        n = 2
        while pid in used_parts:
            pid = f"{raw}_{n}"
            n += 1
        used_parts.add(pid)

        if idx == 0:
            bid = "Body"
            parent = "Root"
        else:
            bid = "".join(tok.capitalize() for tok in re.split(r"[_-]+", pid) if tok) or f"Bone{idx}"
            if bid in used_bones:
                bid = f"{bid}_{idx}"
            parent = "Body"
        used_bones.add(bid)

        parts.append({"id": pid, "bone_id": bid, "source_file": fname, "z_index": idx})
        bones.append({"id": bid, "parent": parent, "part_id": pid})

    return {"asset_id": asset_id, "parts": parts, "bones": bones}


def suggest_scene_config(layer_files: list[str], width: int, height: int, asset_id: str) -> dict:
    """Create a valid starter Recipe C scene_config.json with evenly distributed depth layers."""
    count = max(1, len(layer_files))
    # Far (3400) -> Near (660)
    layers = []
    for idx, fname in enumerate(layer_files):
        frac = idx / max(1, count - 1) if count > 1 else 0.5
        z = round(3400 - frac * (3400 - 660))
        raw_label = re.sub(r"^\d+_", "", Path(fname).stem).replace("_", " ").strip() or fname
        lid = slugify(Path(fname).stem) or f"layer_{idx + 1}"
        layers.append({
            "id": lid,
            "file": fname,
            "label": raw_label,
            "z": max(200, int(z)),
            "visible": True,
            "opacity": 1.0,
            "blur_sigma": 0.0,
        })

    return {
        "width": int(width),
        "height": int(height),
        "duration": 6,
        "fps": 60,
        "focal_length": 1480,
        "base_zoom": 1.04,
        "vignette": 0.05,
        "layers_dir": "layers",
        "output_dir": "export",
        "qa_dir": "qa",
        "output_name": f"{asset_id}_60fps.mp4",
        "camera_mode": "orbit",
        "camera": {"amp_x": 18, "amp_y": 3, "dolly_z": 48, "yaw_deg": -0.5, "pitch_deg": 0.1},
        "fx": {"type": "none", "count": 0, "seed": 1},
        "layers": layers,
    }


def list_task_layers(task: Path) -> list[dict]:
    layers_dir = task / "layers"
    if not layers_dir.is_dir():
        return []
    rows = []
    for path in sorted(layers_dir.iterdir()):
        if not path.is_file() or path.suffix.lower() not in {".png", ".webp", ".jpg", ".jpeg"}:
            continue
        try:
            with Image.open(path) as im:
                w, h = im.size
                bbox = im.convert("RGBA").getchannel("A").getbbox()
        except OSError:
            continue
        rows.append({
            "file": path.name,
            "url": "/files/" + quote(task.name) + "/layers/" + quote(path.name),
            "width": w,
            "height": h,
            "bbox": list(bbox) if bbox else None,
            "non_empty": bbox is not None,
        })
    return rows


def get_task_setup(task: Path) -> dict:
    meta = read_json(task / "task_meta.json")
    recipe = meta["recipe"]
    master_path = task / "original_clean.png"
    width, height = (meta.get("clean_size") or [1024, 1024])[:2]
    if master_path.is_file():
        with Image.open(master_path) as im:
            width, height = im.size

    layer_rows = list_task_layers(task)
    layer_files = [r["file"] for r in layer_rows]
    asset_id = meta.get("asset_id") or task.name
    title = meta.get("title") or asset_id

    if recipe == "recipe_a":
        bp_path = task / "rig_blueprint.json"
        existing = read_json(bp_path) if bp_path.is_file() else None
        suggested = suggest_portrait_blueprint(layer_files, asset_id, title)
        ready = len(layer_files) >= 1
    elif recipe == "recipe_b":
        bp_path = task / "blueprint.json"
        existing = read_json(bp_path) if bp_path.is_file() else None
        suggested = suggest_rig_blueprint(layer_files, asset_id)
        ready = len(layer_files) >= 1
    else:
        bp_path = task / "scene_config.json"
        existing = read_json(bp_path) if bp_path.is_file() else None
        suggested = suggest_scene_config(layer_files, width, height, asset_id)
        ready = len(layer_files) >= 1

    issues = []
    if not layer_files:
        issues.append("Upload at least one RGBA layer PNG (or a layered PSD) before building.")
    for r in layer_rows:
        if r["width"] != width or r["height"] != height:
            issues.append(f"{r['file']} is {r['width']}×{r['height']} (master is {width}×{height}).")

    return {
        "id": task.name,
        "recipe": recipe,
        "title": title,
        "canvas": [width, height],
        "master_url": ("/files/" + quote(task.name) + "/original_clean.png") if master_path.is_file() else None,
        "layers": layer_rows,
        "blueprint": existing,
        "suggested_blueprint": suggested,
        "ready": ready,
        "issues": issues,
    }


def upload_task_layers(
    task: Path,
    *,
    layers: list[dict] | None = None,
    master_b64: str | None = None,
    master_filename: str = "master.png",
    psd_b64: str | None = None,
    replace: bool = False,
) -> dict:
    meta = read_json(task / "task_meta.json")
    layers_dir = task / "layers"
    layers_dir.mkdir(parents=True, exist_ok=True)

    if replace:
        for old in layers_dir.glob("*"):
            if old.is_file():
                old.unlink()

    if psd_b64:
        psd_bytes = _decode_b64(psd_b64)
        master, _ = extract_psd_to_task(task, psd_bytes)
        _write_task_meta(
            task,
            recipe=meta["recipe"],
            asset_id=meta.get("asset_id", task.name),
            title=meta.get("title", task.name),
            master=master,
            raw_name="original_raw.psd",
        )
        return get_task_setup(task)

    master_path = task / "original_clean.png"
    master: Image.Image | None = None
    if master_b64:
        raw_bytes = _decode_b64(master_b64)
        ext = Path(master_filename or "master.png").suffix.lower()
        if ext not in {".png", ".jpg", ".jpeg", ".webp"}:
            ext = ".png"
        atomic_bytes(task / f"original_raw{ext}", raw_bytes)
        with Image.open(BytesIO(raw_bytes)) as im:
            rgba = im.convert("RGBA")
        arr = np.asarray(rgba)
        box = detect_solid_border_crop(arr)
        trimmed = box != (0, 0, rgba.width, rgba.height)
        master = rgba.crop(box) if trimmed else rgba
        master.save(master_path, format="PNG")
        _write_task_meta(
            task,
            recipe=meta["recipe"],
            asset_id=meta.get("asset_id", task.name),
            title=meta.get("title", task.name),
            master=master,
            raw_name=f"original_raw{ext}",
            trimmed=trimmed,
            crop_box=list(box),
        )
    elif master_path.is_file():
        with Image.open(master_path) as im:
            master = im.convert("RGBA")

    if layers:
        decoded_imgs: list[tuple[str, Image.Image]] = []
        used = {p.name for p in layers_dir.iterdir() if p.is_file()}
        for idx, item in enumerate(layers, start=1):
            if not isinstance(item, dict) or not item.get("data_b64"):
                continue
            raw_bytes = _decode_b64(item["data_b64"])
            with Image.open(BytesIO(raw_bytes)) as im:
                rgba = im.convert("RGBA")
            fname = _safe_png_name(str(item.get("filename") or ""), f"layer_{idx:02d}")
            if not replace:
                fname = _unique_name(fname, used)
            else:
                used.add(fname)
            decoded_imgs.append((fname, rgba))

        if decoded_imgs:
            if master is None:
                max_w = max(im.width for _, im in decoded_imgs)
                max_h = max(im.height for _, im in decoded_imgs)
                target_size = (max_w, max_h)
            else:
                target_size = master.size

            recomp = Image.new("RGBA", target_size, (0, 0, 0, 0))
            for fname, rgba in decoded_imgs:
                fitted = _fit_to_canvas(rgba, target_size)
                fitted.save(layers_dir / fname, format="PNG")
                recomp.alpha_composite(fitted)

            if master is None:
                recomp.save(master_path, format="PNG")
                _write_task_meta(
                    task,
                    recipe=meta["recipe"],
                    asset_id=meta.get("asset_id", task.name),
                    title=meta.get("title", task.name),
                    master=recomp,
                    raw_name="original_clean.png",
                )

    return get_task_setup(task)


def create_task(
    root_dir: Path,
    *,
    recipe: str,
    title: str = "",
    asset_id: str = "",
    master_b64: str | None = None,
    master_filename: str = "master.png",
    psd_b64: str | None = None,
    layers: list[dict] | None = None,
) -> Path:
    if recipe not in RECIPES:
        raise ValueError(f"Unsupported recipe: {recipe}")
    if not psd_b64 and not master_b64 and not layers:
        raise ValueError("Provide a PSD file, a master image, or at least one layer PNG.")

    clean_title = (title or asset_id or Path(master_filename).stem or "Untitled Asset").strip()
    raw_slug = slugify(asset_id or clean_title)
    # Keep folder names ASCII-safe for Godot res:// paths across platforms.
    ascii_slug = re.sub(r"[^a-zA-Z0-9_-]+", "_", raw_slug).strip("_").lower() or f"{recipe}_asset"
    tasks_root = (root_dir / "tasks").resolve()
    tasks_root.mkdir(parents=True, exist_ok=True)

    task_name = ascii_slug
    if (tasks_root / task_name).exists():
        stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        task_name = f"{ascii_slug}_{stamp}"
        counter = 2
        while (tasks_root / task_name).exists():
            task_name = f"{ascii_slug}_{stamp}_{counter}"
            counter += 1

    task = tasks_root / task_name
    for sub in ("stage0", "raw_crops", "layers", "qa", "export"):
        (task / sub).mkdir(parents=True, exist_ok=True)

    # Seed placeholder meta so upload_task_layers can update it atomically.
    write_json(task / "task_meta.json", {
        "schema": "l2d_task/1.0",
        "created_at": datetime.now().isoformat(timespec="seconds"),
        "recipe": recipe,
        "asset_id": task_name,
        "title": clean_title,
        "original_clean": "original_clean.png",
        "clean_size": [1024, 1024],
        "aspect_ratio": "1:1",
    })

    try:
        setup = upload_task_layers(
            task,
            layers=layers,
            master_b64=master_b64,
            master_filename=master_filename,
            psd_b64=psd_b64,
            replace=True,
        )
        # Persist initial suggested config if layers exist so the task is ready to review or build.
        if setup["layers"]:
            if recipe == "recipe_a":
                write_json(task / "rig_blueprint.json", setup["suggested_blueprint"])
            elif recipe == "recipe_b":
                write_json(task / "blueprint.json", setup["suggested_blueprint"])
            elif recipe == "recipe_c":
                write_json(task / "scene_config.json", setup["suggested_blueprint"])
    except Exception:
        shutil.rmtree(task, ignore_errors=True)
        raise

    return task


def build_task(task: Path, blueprint: dict | None = None, *, validate_rig=None, validate_scene_config=None) -> dict:
    """Build export artifacts from the task's layers and blueprint/config."""
    meta = read_json(task / "task_meta.json")
    recipe = meta["recipe"]
    layers_dir = task / "layers"

    if recipe == "recipe_a":
        bp_path = task / "rig_blueprint.json"
        if blueprint is not None:
            if not isinstance(blueprint, dict) or not isinstance(blueprint.get("parts"), list) or not blueprint["parts"]:
                raise ValueError("Portrait blueprint requires at least one part.")
            seen_ids: set[str] = set()
            for part in blueprint["parts"]:
                pid = str(part.get("id", "")).strip()
                src_file = str(part.get("source_file", "")).strip()
                if not pid or pid in seen_ids:
                    raise ValueError(f"Duplicate or empty part id: {pid}")
                if not src_file or not (layers_dir / Path(src_file).name).is_file():
                    raise ValueError(f"Missing layer file: {src_file}")
                seen_ids.add(pid)
            write_json(bp_path, blueprint)
        if not bp_path.is_file():
            setup = get_task_setup(task)
            if not setup["layers"]:
                raise ValueError("Upload at least one layer PNG before building.")
            write_json(bp_path, setup["suggested_blueprint"])

        # Normalize any off-size layer to master dimensions before packing.
        master_path = task / "original_clean.png"
        with Image.open(master_path) as m_im:
            master_size = m_im.size
        bp = read_json(bp_path)
        for part in bp["parts"]:
            for fname in [part["source_file"], *part.get("variants", {}).values()]:
                p = layers_dir / fname
                if p.is_file():
                    with Image.open(p) as lim:
                        if lim.size != master_size or lim.mode != "RGBA":
                            _fit_to_canvas(lim, master_size).save(p, format="PNG")

        export_dir = task / "export"
        with tempfile.TemporaryDirectory(dir=task) as tmp:
            stage = Path(tmp)
            shutil.copy2(master_path, stage / "original_clean.png")
            shutil.copytree(layers_dir, stage / "layers")
            cmd_pack_rig(stage, bp_path, preserve_hd=bool(bp.get("preserve_hd")))
            build_mesh_rig(stage)
            if validate_rig is not None:
                validate_rig(read_json(stage / "export/mesh_rig.json"))
            # Publish atomically, preserving backup of prior mesh_rig.json if present.
            if (export_dir / "mesh_rig.json").is_file():
                atomic_bytes(export_dir / "mesh_rig.json.bak", (export_dir / "mesh_rig.json").read_bytes())
            if export_dir.exists():
                backup_bak = export_dir / "mesh_rig.json.bak"
                bak_bytes = backup_bak.read_bytes() if backup_bak.is_file() else None
                shutil.rmtree(export_dir)
                (stage / "export").rename(export_dir)
                if bak_bytes is not None:
                    atomic_bytes(export_dir / "mesh_rig.json.bak", bak_bytes)
            else:
                (stage / "export").rename(export_dir)
        return {"ok": True, "recipe": recipe, "parts": len(bp["parts"])}

    if recipe == "recipe_b":
        bp_path = task / "blueprint.json"
        if blueprint is not None:
            if not isinstance(blueprint, dict) or not isinstance(blueprint.get("parts"), list) or not blueprint["parts"]:
                raise ValueError("Rig blueprint requires at least one part.")
            write_json(bp_path, blueprint)
        if not bp_path.is_file():
            setup = get_task_setup(task)
            if not setup["layers"]:
                raise ValueError("Upload at least one layer PNG before building.")
            write_json(bp_path, setup["suggested_blueprint"])

        proc = subprocess.run(
            [sys.executable, str(ROOT / "core/rig_tools.py"), "pack", "--task-dir", str(task), "--blueprint", str(bp_path)],
            capture_output=True,
            encoding="utf-8",
            errors="replace",
        )
        if proc.returncode != 0:
            raise ValueError((proc.stderr or proc.stdout or "Failed to pack rig skeleton")[-2000:])
        project = build_rig_project(task)
        validate_rig_project(project)
        return {"ok": True, "recipe": recipe, "bones": len(project["bones"]), "parts": len(project["parts"])}

    if recipe == "recipe_c":
        cfg_path = task / "scene_config.json"
        cfg = blueprint if blueprint is not None else (read_json(cfg_path) if cfg_path.is_file() else get_task_setup(task)["suggested_blueprint"])
        if validate_scene_config is not None:
            validate_scene_config(cfg, task)
        write_json(cfg_path, cfg)
        return {"ok": True, "recipe": recipe, "layers": len(cfg["layers"])}

    raise ValueError(f"Unsupported recipe: {recipe}")


def delete_task(root_dir: Path, task_id: str) -> None:
    tasks_root = (root_dir / "tasks").resolve()
    target = (tasks_root / task_id).resolve()
    if target.parent != tasks_root or target.name != task_id or not (target / "task_meta.json").is_file():
        raise FileNotFoundError(f"Unknown task: {task_id}")
    shutil.rmtree(target)
