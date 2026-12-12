#!/usr/bin/env python3
"""Initialize an isolated timestamped L2D task directory and normalize input artwork."""

from __future__ import annotations

import argparse
import json
import re
import shutil
from datetime import datetime
from pathlib import Path

import numpy as np
from PIL import Image


SUPPORTED_RATIOS: list[tuple[str, float]] = [
    ("1:1", 1.0),
    ("4:5", 4.0 / 5.0),
    ("3:4", 3.0 / 4.0),
    ("2:3", 2.0 / 3.0),
    ("9:16", 9.0 / 16.0),
    ("5:4", 5.0 / 4.0),
    ("4:3", 4.0 / 3.0),
    ("3:2", 3.0 / 2.0),
    ("16:9", 16.0 / 9.0),
    ("21:9", 21.0 / 9.0),
]


def slugify(text: str) -> str:
    slug = re.sub(r"[^a-zA-Z0-9_\u4e00-\u9fff-]+", "_", text.strip())
    slug = re.sub(r"_+", "_", slug).strip("_")
    return slug or "asset"


def closest_aspect_ratio(w: int, h: int) -> str:
    ratio = w / max(h, 1)
    best_name, _ = min(SUPPORTED_RATIOS, key=lambda item: abs(item[1] - ratio))
    return best_name


def detect_solid_border_crop(rgba: np.ndarray, tol: float = 10.0, max_trim_frac: float = 0.15) -> tuple[int, int, int, int]:
    """Detect uniform opaque outer framing borders (e.g. grey/white/black margins) safely."""
    h, w, _ = rgba.shape
    alpha = rgba[..., 3]
    # Do not border-trim images that already have transparent margins (portraits/sprites).
    border_alpha = np.concatenate([alpha[0, :], alpha[-1, :], alpha[:, 0], alpha[:, -1]])
    if float((border_alpha < 250).mean()) > 0.05:
        return (0, 0, w, h)

    corners = np.array([
        rgba[0, 0, :3],
        rgba[0, w - 1, :3],
        rgba[h - 1, 0, :3],
        rgba[h - 1, w - 1, :3],
    ], dtype=np.float32)
    ref = np.median(corners, axis=0)
    if float(np.max(np.abs(corners - ref))) > tol:
        return (0, 0, w, h)

    rgb = rgba[..., :3].astype(np.float32)
    diff = np.max(np.abs(rgb - ref[None, None, :]), axis=-1)
    is_bg = diff <= tol

    max_y = int(h * max_trim_frac)
    max_x = int(w * max_trim_frac)

    top = 0
    while top < max_y and float(is_bg[top, :].mean()) > 0.995:
        top += 1
    bottom = h
    while (h - bottom) < max_y and float(is_bg[bottom - 1, :].mean()) > 0.995:
        bottom -= 1
    left = 0
    while left < max_x and float(is_bg[top:bottom, left].mean()) > 0.995:
        left += 1
    right = w
    while (w - right) < max_x and float(is_bg[top:bottom, right - 1].mean()) > 0.995:
        right -= 1

    # Only apply trim if at least 2 pixels were removed on some edge and result remains valid.
    if (top >= 2 or (h - bottom) >= 2 or left >= 2 or (w - right) >= 2) and (right - left) >= 64 and (bottom - top) >= 64:
        return (left, top, right, bottom)
    return (0, 0, w, h)


def main() -> None:
    parser = argparse.ArgumentParser(description="Initialize an L2D task workspace from a single source image.")
    parser.add_argument("--input", required=True, help="Path to source image (PNG/JPG/WebP)")
    parser.add_argument("--recipe", required=True, choices=["recipe_a", "recipe_b", "recipe_c", "smoke"], help="Production recipe")
    parser.add_argument("--asset-id", default="", help="Optional asset identifier (defaults to input filename stem)")
    parser.add_argument("--tasks-root", default=str(Path(__file__).resolve().parent.parent / "tasks"), help="Root tasks directory")
    parser.add_argument("--no-trim", action="store_true", help="Disable automatic uniform outer border trimming")
    args = parser.parse_args()

    src = Path(args.input).expanduser().resolve()
    if not src.is_file():
        raise SystemExit(f"Input image not found: {src}")

    asset_id = slugify(args.asset_id or src.stem)
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    task_dir = Path(args.tasks_root).expanduser().resolve() / f"{args.recipe}_{asset_id}_{stamp}"

    for sub in ("stage0", "raw_crops", "layers", "qa", "export"):
        (task_dir / sub).mkdir(parents=True, exist_ok=True)

    raw_copy = task_dir / f"original_raw{src.suffix.lower()}"
    shutil.copy2(src, raw_copy)

    im = Image.open(src)
    orig_mode = im.mode
    orig_size = list(im.size)
    rgba = im.convert("RGBA")
    arr = np.asarray(rgba)

    crop_box = (0, 0, rgba.width, rgba.height) if args.no_trim else detect_solid_border_crop(arr)
    trimmed = crop_box != (0, 0, rgba.width, rgba.height)
    clean = rgba.crop(crop_box) if trimmed else rgba
    clean_path = task_dir / "original_clean.png"
    # Keep the original backup intact and export only the normalized pixels.
    Image.fromarray(np.asarray(clean)).save(clean_path, format="PNG")

    clean_arr = np.asarray(clean)
    alpha0_pct = round(float((clean_arr[..., 3] == 0).mean() * 100.0), 2)
    semi_pct = round(float(((clean_arr[..., 3] > 0) & (clean_arr[..., 3] < 255)).mean() * 100.0), 2)

    meta = {
        "schema": "l2d_task/1.0",
        "created_at": datetime.now().isoformat(timespec="seconds"),
        "recipe": args.recipe,
        "asset_id": asset_id,
        "original_raw": raw_copy.name,
        "original_clean": clean_path.name,
        "original_mode": orig_mode,
        "original_size": orig_size,
        "clean_size": [clean.width, clean.height],
        "trimmed_border": trimmed,
        "crop_box": list(crop_box),
        "aspect_ratio": closest_aspect_ratio(clean.width, clean.height),
        "exact_ratio": round(clean.width / max(clean.height, 1), 4),
        "alpha0_pct": alpha0_pct,
        "semi_alpha_pct": semi_pct,
    }
    meta_path = task_dir / "task_meta.json"
    meta_path.write_text(json.dumps(meta, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    # Shell callers can open the task directly. Stored filenames remain portable.
    result = dict(meta, task_dir=str(task_dir), original_raw=str(raw_copy), original_clean=str(clean_path))
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
