#!/usr/bin/env python3
"""Pack transparent PNG animation frames into a Godot-ready SpriteSheet + manifest.json + QA contact sheet."""

from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

from qa_verify import make_checkerboard


def pack_spritesheet(
    frames_dir: Path,
    out_dir: Path,
    anim_name: str,
    fps: int = 24,
    cols: int = 0,
    trim_union: bool = True,
    pad: int = 12,
    qa_contact: Path | None = None,
) -> dict:
    frame_files = sorted([p for p in frames_dir.iterdir() if p.is_file() and p.suffix.lower() == ".png"])
    if not frame_files:
        raise SystemExit(f"No PNG frames found in {frames_dir}")

    imgs = [Image.open(p).convert("RGBA") for p in frame_files]
    w, h = imgs[0].size

    # Compute union bounding box across ALL frames so cell size is tight yet character never shifts/jitters!
    if trim_union:
        min_x, min_y, max_x, max_y = w, h, 0, 0
        for im in imgs:
            a = np.asarray(im)[..., 3]
            ys, xs = np.nonzero(a > 8)
            if len(xs) > 0:
                min_x = min(min_x, int(xs.min()))
                min_y = min(min_y, int(ys.min()))
                max_x = max(max_x, int(xs.max()) + 1)
                max_y = max(max_y, int(ys.max()) + 1)
        if max_x > min_x and max_y > min_y:
            x0 = max(0, min_x - pad)
            y0 = max(0, min_y - pad)
            x1 = min(w, max_x + pad)
            y1 = min(h, max_y + pad)
            # Round cell dimensions up to even pixels for clean GPU UVs
            cw = ((x1 - x0) + 1) & ~1
            ch = ((y1 - y0) + 1) & ~1
            x1 = min(w, x0 + cw)
            y1 = min(h, y0 + ch)
            cropped = []
            for im in imgs:
                cell = Image.new("RGBA", (cw, ch), (0, 0, 0, 0))
                cell.paste(im.crop((x0, y0, x1, y1)), (0, 0))
                cropped.append(cell)
            imgs = cropped
            crop_box = [x0, y0, cw, ch]
        else:
            cw, ch = w, h
            crop_box = [0, 0, w, h]
    else:
        cw, ch = w, h
        crop_box = [0, 0, w, h]

    n = len(imgs)
    if cols <= 0:
        cols = min(n, max(4, int(math.ceil(math.sqrt(n * (ch / max(cw, 1)))))))
    rows = int(math.ceil(n / cols))

    sheet = Image.new("RGBA", (cols * cw, rows * ch), (0, 0, 0, 0))
    for i, im in enumerate(imgs):
        r, c = divmod(i, cols)
        sheet.paste(im, (c * cw, r * ch))

    out_dir.mkdir(parents=True, exist_ok=True)
    sheet_path = out_dir / f"{anim_name}_sheet.png"
    sheet.save(sheet_path, format="PNG")

    # Save labeled checkerboard contact sheet for visual QA
    contact_path = qa_contact or (out_dir / f"{anim_name}_qa_contact.png")
    tw = min(320, cw)
    th = max(80, int(round(tw * ch / max(cw, 1))))
    cpad, hdr = 10, 26
    c_cols = min(6, n)
    c_rows = int(math.ceil(n / c_cols))
    contact = Image.new("RGB", (cpad + c_cols * (tw + cpad), cpad + c_rows * (th + hdr + cpad)), (14, 17, 26))
    draw = ImageDraw.Draw(contact)
    chk = make_checkerboard(tw, th, cell=10)
    for i, im in enumerate(imgs):
        r, c = divmod(i, c_cols)
        x = cpad + c * (tw + cpad)
        y = cpad + r * (th + hdr + cpad)
        thumb = im.resize((tw, th), Image.LANCZOS)
        shown = Image.alpha_composite(chk.copy(), thumb).convert("RGB")
        contact.paste(shown, (x, y + hdr))
        draw.rectangle([x - 1, y + hdr - 1, x + tw, y + hdr + th], outline=(72, 92, 128), width=1)
        t_sec = i / max(fps, 1)
        draw.text((x + 4, y + 6), f"F{i:02d}  {t_sec:.2f}s", fill=(230, 240, 255))
    contact_path.parent.mkdir(parents=True, exist_ok=True)
    contact.save(contact_path, format="PNG")

    manifest = {
        "schema": "l2d_spritesheet/1.0",
        "animation": anim_name,
        "sheet_file": sheet_path.name,
        "fps": fps,
        "frame_count": n,
        "duration_sec": round(n / max(fps, 1), 3),
        "hframes": cols,
        "vframes": rows,
        "cell_size": [cw, ch],
        "sheet_size": [cols * cw, rows * ch],
        "union_crop_from_source": crop_box,
        "source_frame_size": [w, h],
        "transparent_rgba": True,
        "frames": [p.name for p in frame_files],
    }
    manifest_path = out_dir / f"{anim_name}_manifest.json"
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return {
        "sheet": str(sheet_path),
        "manifest": str(manifest_path),
        "qa_contact": str(contact_path),
        "frame_count": n,
        "grid": f"{cols}x{rows}",
        "cell_size": [cw, ch],
        "sheet_size": [cols * cw, rows * ch],
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Pack transparent PNG frames into a SpriteSheet + manifest.json.")
    parser.add_argument("--frames-dir", required=True)
    parser.add_argument("--out-dir", required=True)
    parser.add_argument("--anim", required=True)
    parser.add_argument("--fps", type=int, default=24)
    parser.add_argument("--cols", type=int, default=0)
    parser.add_argument("--no-trim", action="store_true")
    parser.add_argument("--qa-contact", default="")
    args = parser.parse_args()

    res = pack_spritesheet(
        Path(args.frames_dir).resolve(),
        Path(args.out_dir).resolve(),
        anim_name=args.anim,
        fps=args.fps,
        cols=args.cols,
        trim_union=not args.no_trim,
        qa_contact=Path(args.qa_contact).resolve() if args.qa_contact else None,
    )
    print(json.dumps(res, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
