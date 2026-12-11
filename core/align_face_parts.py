#!/usr/bin/env python3
"""Register isolated eye irises pixel-accurately against original_clean.png strictly inside each eye's sclera ROI.
Prevents isolated floating iris layers from drifting or scaling relative to sclera/lashes.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np
from PIL import Image


def align_irises_inside_sclera(task_dir: Path) -> dict:
    orig = np.asarray(Image.open(task_dir / "original_clean.png").convert("RGB"))
    layers = task_dir / "layers"
    results = {}
    bp = task_dir / "rig_blueprint.json"
    sources = ({p["id"]: p["source_file"] for p in json.loads(bp.read_text(encoding="utf-8-sig"))["parts"]}
               if bp.is_file() else {})

    for side, scl_f, iris_f in [
        ("R", "08_eye_R_sclera.png", "10_eye_R_iris.png"),
        ("L", "09_eye_L_sclera.png", "11_eye_L_iris.png"),
    ]:
        scl_p = layers / sources.get(f"eye_{side}_sclera", scl_f)
        iris_p = layers / sources.get(f"eye_{side}_iris", iris_f)
        if not scl_p.is_file() or not iris_p.is_file():
            continue

        scl = np.asarray(Image.open(scl_p).convert("RGBA"))
        iris = np.asarray(Image.open(iris_p).convert("RGBA"))
        scl_mask = (scl[..., 3] > 24).astype(np.uint8)
        eye_roi_mask = cv2.dilate(scl_mask, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9))) > 0

        # Identify genuine iris/pupil pixels in original_clean.png strictly inside the eye sclera ROI:
        # anything significantly non-white (colored or dark pupil) inside the white sclera mask!
        r = orig[..., 0].astype(np.float32)
        g = orig[..., 1].astype(np.float32)
        b = orig[..., 2].astype(np.float32)
        luma = 0.299 * r + 0.587 * g + 0.114 * b
        chroma = np.maximum(np.maximum(r, g), b) - np.minimum(np.minimum(r, g), b)
        orig_iris_mask = eye_roi_mask & ((chroma > 35.0) | (luma < 140.0))

        oy, ox = np.where(orig_iris_mask)
        iy, ix = np.where(iris[..., 3] > 24)
        if len(ox) < 20 or len(ix) < 20:
            results[side] = {"skipped": True, "reason": "insufficient_pixels"}
            continue

        ox1, ox2, oy1, oy2 = float(ox.min()), float(ox.max()), float(oy.min()), float(oy.max())
        ix1, ix2, iy1, iy2 = float(ix.min()), float(ix.max()), float(iy.min()), float(iy.max())
        orig_cx, orig_cy = (ox1 + ox2) * 0.5, (oy1 + oy2) * 0.5
        iris_cx, iris_cy = (ix1 + ix2) * 0.5, (iy1 + iy2) * 0.5
        ow = max(1.0, ox2 - ox1)
        iw = max(1.0, ix2 - ix1)
        scale = min(1.18, max(0.60, ow / iw))

        H, W, _ = iris.shape
        M = np.array(
            [
                [scale, 0.0, orig_cx - scale * iris_cx],
                [0.0, scale, orig_cy - scale * iris_cy],
            ],
            dtype=np.float32,
        )
        aligned = cv2.warpAffine(
            iris, M, (W, H), flags=cv2.INTER_LANCZOS4, borderMode=cv2.BORDER_CONSTANT, borderValue=(0, 0, 0, 0)
        )
        Image.fromarray(aligned, "RGBA").save(iris_p, format="PNG")
        results[side] = {
            "orig_center": [round(orig_cx, 1), round(orig_cy, 1)],
            "iris_center_before": [round(iris_cx, 1), round(iris_cy, 1)],
            "scale": round(scale, 3),
        }

    return results


def main() -> None:
    parser = argparse.ArgumentParser(description="Lock eye irises to original_clean.png strictly inside sclera masks.")
    parser.add_argument("--task-dir", required=True)
    args = parser.parse_args()
    task = Path(args.task_dir).expanduser().resolve()
    results = align_irises_inside_sclera(task)
    print(json.dumps(results, ensure_ascii=False, indent=2))
    if (task / "rig_blueprint.json").is_file():
        parts = json.loads((task / "rig_blueprint.json").read_text(encoding="utf-8-sig"))["parts"]
        for side in ("R", "L"):
            if any(p["id"] == f"eye_{side}_iris" for p in parts) and not results.get(side, {}).get("orig_center"):
                raise SystemExit(f"Could not register {side} iris; inspect eye layers and eye-white mask")


if __name__ == "__main__":
    main()
