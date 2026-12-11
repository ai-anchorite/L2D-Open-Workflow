#!/usr/bin/env python3
"""Generate rate-limit-safe prompts.json and copy-pasteable prompts.md for an L2D task."""

from __future__ import annotations

import argparse
import json
from pathlib import Path


NO_GREEN_SCREEN_RULE = (
    "Output a PNG with a 100% true transparent alpha background "
    "(no solid color fill, no white background, no black background, no checkerboard pattern)."
)

PIXEL_LOCK_RULE = (
    "Preserve 100% of Image 1's exact original pixel coordinates, scale, framing, perspective, "
    "lineart weight, brushwork, lighting, and color palette—do not crop, zoom, pan, shift, brighten, or add borders."
)


def build_prompt_files(task_dir: Path, spec_path: Path, max_concurrency: int = 3) -> dict:
    meta = json.loads((task_dir / "task_meta.json").read_text(encoding="utf-8-sig"))
    spec = json.loads(spec_path.read_text(encoding="utf-8-sig"))
    aspect = meta["aspect_ratio"]
    layers = spec.get("layers", [])

    enriched = []
    for idx, item in enumerate(layers):
        transparent = bool(item.get("transparent", idx > 0))
        base_prompt = item["prompt"].strip()
        parts = [base_prompt, PIXEL_LOCK_RULE]
        if transparent:
            parts.append(NO_GREEN_SCREEN_RULE)
        parts.append(f"Target aspect ratio: {aspect}.")
        full_prompt = " ".join(parts)

        # Safety check: forbid accidental green-screen wording in transparent prompts
        if transparent and any(bad in full_prompt.lower() for bad in ("#00ff00", "green screen", "chroma key")):
            raise ValueError(f"Layer {item['id']} violates no-green-screen invariant!")

        enriched.append({
            "index": idx,
            "id": item["id"],
            "filename": item.get("filename", f"{idx:02d}_{item['id']}.png"),
            "role": item.get("role", ""),
            "z": item.get("z", idx),
            "transparent": transparent,
            "crop": item.get("crop"),
            "batch": (idx // max_concurrency) + 1,
            "prompt": full_prompt,
        })

    out_json = {
        "schema": "l2d_prompts/1.0",
        "recipe": meta["recipe"],
        "asset_id": meta["asset_id"],
        "aspect_ratio": aspect,
        "clean_image": meta["original_clean"],
        "max_concurrency": max_concurrency,
        "layers": enriched,
    }
    json_path = task_dir / "prompts.json"
    json_path.write_text(json.dumps(out_json, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    # Human-friendly prompts.md (for Flow Studio / Gemini Web manual fallback)
    md_lines = [
        f"# 拆层提示词留存 — `{meta['asset_id']}` ({meta['recipe']})",
        "",
        f"- **底图**：`{meta['original_clean']}`",
        f"- **尺寸 / 比例**：`{meta['clean_size'][0]}×{meta['clean_size'][1]}`（`{aspect}`）",
        f"- **最大并发批大小**：`{max_concurrency}`（防风控；429/503 立即停止并可拿下方单层词去网页端补齐）",
        "",
        "## 分层总览",
        "",
        "| Batch | 文件名 | 角色 | Z / 序 | 透明底 |",
        "|---:|---|---|---:|:---:|",
    ]
    for item in enriched:
        md_lines.append(
            f"| {item['batch']} | `{item['filename']}` | {item['role']} | {item['z']} | {'RGBA' if item['transparent'] else 'Opaque'} |"
        )
    md_lines += ["", "## 逐层英文提示词（可直接粘贴至 Google Flow / Gemini Web）", ""]
    for item in enriched:
        md_lines += [
            f"### Batch {item['batch']} · `{item['filename']}` — {item['role']}",
            "",
            "```text",
            item["prompt"],
            "```",
            "",
        ]

    md_path = task_dir / "prompts.md"
    md_path.write_text("\n".join(md_lines), encoding="utf-8")
    return {"prompts_json": str(json_path), "prompts_md": str(md_path), "layer_count": len(enriched)}


def main() -> None:
    parser = argparse.ArgumentParser(description="Build prompts.json and prompts.md from a layer spec JSON.")
    parser.add_argument("--task-dir", required=True, help="Task directory initialized by init_task.py")
    parser.add_argument("--spec", required=True, help="Layer specification JSON file")
    parser.add_argument("--max-concurrency", type=int, default=3, help="Batch concurrency cap (<=3 recommended)")
    args = parser.parse_args()

    res = build_prompt_files(Path(args.task_dir).resolve(), Path(args.spec).resolve(), min(args.max_concurrency, 3))
    print(json.dumps(res, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
