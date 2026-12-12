"""Attach registered detail art to an existing rig without rebuilding user weights."""
from __future__ import annotations

import argparse
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from PIL import Image

if __package__:
    from .mesh_builder import read_json, write_json, atomic_bytes
    from .portrait_hd import valid_hd_size
else:
    from mesh_builder import read_json, write_json, atomic_bytes
    from portrait_hd import valid_hd_size


def attach_details(task_dir: Path) -> list[str]:
    """Map native/<texture>.png and native/<texture>_underlay.png to matching base UVs."""
    root = task_dir.resolve(strict=True)
    export, source = root / "export", root / "native"
    paths = [export / "rig.json", export / "mesh_rig.json"]
    out = export / "parts" / "detail"
    for path in [*paths, source, out]:
        if not path.resolve().is_relative_to(root):
            raise ValueError("Detail import must stay inside the portrait task")
    rigs = [read_json(path) for path in paths]
    mesh = {p["id"]: p for p in rigs[1]["parts"]}
    pending = {}
    used = set()
    for part in rigs[0]["parts"]:
        other = mesh[part["id"]]
        if any(part.get(k) != other.get(k) for k in ("file", "variants", "bounds")):
            raise ValueError(f"Different export and tuned UV frames for {part['id']}")
        stem = Path(part["file"]).stem
        names = [(stem, "hd_file", None), (stem + "_underlay", "underlay_file", None)]
        names += [(Path(f).stem, "hd_variants", key) for key, f in part.get("variants", {}).items()]
        for name, field, key in names:
            src = source / (name + ".png")
            if not src.is_file():
                continue
            if not src.resolve().is_relative_to(source.resolve()) or src.name in used:
                raise ValueError(f"Invalid or ambiguous source: {src.name}")
            used.add(src.name)
            under = field == "underlay_file"
            if under and (part.get("clip_to") or other["mesh"]["deform_mode"] != "lbs"):
                raise ValueError("Underlay needs an unclipped skeletal parent layer")
            logical = tuple(part["bounds"][2:])
            with Image.open(src) as im:
                if (im.format != "PNG" or im.mode != "RGBA" or not im.getchannel("A").getbbox()
                        or not (im.size == logical if under else valid_hd_size(im.size, logical))):
                    raise ValueError(f"{src.name}: expected nonempty RGBA and matching UV frame {logical}")
                # Export pixels only. Author metadata and editor notes belong to the source.
                buffer = BytesIO()
                Image.frombytes("RGBA", im.size, im.tobytes()).save(buffer, format="PNG")
                payload = buffer.getvalue()
            dest = out / f"{name}-{sha256(payload).hexdigest()[:12]}.png"
            pending[dest] = payload
            for row in (part, other):
                target = row.setdefault(field, {}) if key else row
                target[key or field] = dest.relative_to(export).as_posix()
    unknown = {p.name for p in source.glob("*.png")} - used
    if unknown or not pending:
        raise ValueError(f"Check native/ against the exported PNG names. Unmatched: {sorted(unknown)}")
    # Validate all frames first. Content-addressed paths keep old references usable.
    for dest, payload in pending.items():
        atomic_bytes(dest, payload)
    for path, rig in zip(paths, rigs):
        write_json(path, rig)
    return sorted(used)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("task_dir", type=Path)
    print("Attached", len(attach_details(parser.parse_args().task_dir)), "registered textures")
