#!/usr/bin/env python3
"""Stitch Godot M2 stress-test captures into a labeled 3x2 visual QA sheet."""

from __future__ import annotations

import argparse
from pathlib import Path
from PIL import Image, ImageDraw


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--qa-dir", required=True)
    parser.add_argument("--prefix", default="m2_0")
    parser.add_argument("--out", default="m2_godot_stress_sheet.png")
    args = parser.parse_args()

    qa_dir = Path(args.qa_dir).expanduser().resolve()
    files = sorted(qa_dir.glob(f"{args.prefix}*.png"))
    if not files:
        raise SystemExit(f"No {args.prefix}*.png captures found in {qa_dir}")

    tw, th = 640, 360
    pad, hdr = 14, 32
    cols = 3
    rows = (len(files) + cols - 1) // cols
    sheet = Image.new("RGB", (pad + cols * (tw + pad), pad + rows * (th + hdr + pad)), (14, 17, 26))
    draw = ImageDraw.Draw(sheet)

    for idx, f in enumerate(files):
        col, row = idx % cols, idx // cols
        x = pad + col * (tw + pad)
        y = pad + row * (th + hdr + pad)
        im = Image.open(f).convert("RGB").resize((tw, th), Image.LANCZOS)
        sheet.paste(im, (x, y + hdr))
        draw.rectangle([x - 1, y + hdr - 1, x + tw, y + hdr + th], outline=(80, 102, 138), width=1)
        draw.text((x + 6, y + 8), f.stem, fill=(235, 242, 255))

    out_path = qa_dir / args.out
    sheet.save(out_path, format="PNG")
    print(f"Saved stress sheet: {out_path} ({len(files)} panels)")


if __name__ == "__main__":
    main()
