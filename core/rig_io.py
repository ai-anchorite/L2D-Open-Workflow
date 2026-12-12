"""Rig file access shared by the editor and image processing tools."""
import json
from pathlib import Path
import tempfile


SCHEMA = "l2d_mesh_rig/2.0"


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def atomic_bytes(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as stream:
        tmp = Path(stream.name)
    try:
        tmp.write_bytes(data)
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)


def write_json(path, data):
    atomic_bytes(path, (json.dumps(data, ensure_ascii=False, allow_nan=False) + "\n").encode("utf-8"))
