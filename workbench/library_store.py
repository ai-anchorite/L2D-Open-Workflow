"""Persistent user metadata and live task artifact discovery."""
from datetime import datetime
from pathlib import Path
from threading import RLock
from urllib.parse import quote

from core.mesh_builder import read_json, write_json


CATEGORIES = {"recipe_a": "portrait", "recipe_b": "rig", "recipe_c": "cutscene"}
STATUSES = {"raw", "washed", "layered", "rigged", "approved"}
SCHEMA = "l2d_library/1.0"


def timestamp():
    return datetime.now().astimezone().isoformat(timespec="seconds")


def enrich(task):
    def url(*paths):
        for rel in paths:
            if (task / rel).is_file():
                return "/files/" + quote(task.name) + "/" + quote(rel)
        return None

    report = task / "qa/qa_report.json"
    qa = read_json(report) if report.is_file() else {}
    count = qa.get("layer_count")
    if count is None:
        count = sum(p.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp"} and p.is_file()
                    for p in (task / "layers").glob("*"))
    return dict(thumb_url=url("original_clean.png", "qa/recomposited.png", "original_raw.png"),
                wash_compare_url=url("qa/wash_compare.png"), qa_diff_url=url("qa/qa_diff_sheet.png"),
                qa_layers_url=url("qa/qa_layers_composite.png"), qa_ok=qa.get("ok"),
                psnr_db=(qa.get("G03_rest_fidelity") or {}).get("psnr_db"), layer_count=count,
                has_mesh_rig=(task / "export/mesh_rig.json").is_file(),
                has_rig_project=(task / "export/rig_project.json").is_file(),
                has_rig_json=(task / "export/rig.json").is_file(),
                has_skeleton_spec=(task / "export/skeleton_spec.json").is_file(),
                has_scene_config=(task / "scene_config.json").is_file())


class LibraryStore:
    def __init__(self, root_dir):
        self.root = Path(root_dir).resolve()
        self.index = self.root / "library/index.json"
        self.lock = RLock()

    def _refresh(self, asset_id=None, edits=None):
        previous = read_json(self.index) if self.index.exists() else {}
        old = {a["id"]: a for a in previous.get("assets", [])}
        rows, enriched = [], []
        tasks = self.root / "tasks"
        for meta_path in sorted(tasks.glob("*/task_meta.json")):
            task = meta_path.parent
            if task.resolve().parent != tasks or meta_path.resolve().parent != task:
                continue
            meta = read_json(meta_path)
            recipe = meta.get("recipe")
            if recipe not in CATEGORIES:
                continue
            fields = enrich(task)
            row = dict(old.get(task.name, {}))
            if not row:
                label = meta.get("title") or meta.get("asset_id", task.name)
                if fields["has_rig_json"]:
                    label = read_json(task / "export/rig.json").get("label", label)
                status = "raw"
                if fields["has_rig_json"] or fields["has_skeleton_spec"] or fields["has_scene_config"]:
                    status = "rigged"
                elif fields["layer_count"]:
                    status = "layered"
                elif meta.get("washed"):
                    status = "washed"
                row.update(title=label, tags=[], notes="", status=status, updated_at=timestamp())
            row.update(id=task.name, task_dir=task.name, recipe=recipe, category=CATEGORIES[recipe])
            if task.name == asset_id and edits:
                row.update(edits, updated_at=timestamp())
            rows.append(row)
            enriched.append({**row, **fields})
        if asset_id and all(a["id"] != asset_id for a in rows):
            raise FileNotFoundError("Unknown asset")
        catalog = dict(schema=SCHEMA, assets=rows)
        if catalog != previous:
            write_json(self.index, catalog)
        return dict(schema=SCHEMA, assets=enriched)

    def scan(self):
        with self.lock:
            return self._refresh()

    def asset(self, asset_id):
        for row in self.scan()["assets"]:
            if row["id"] == asset_id:
                return row
        raise FileNotFoundError("Unknown asset")

    def patch(self, asset_id, edits):
        if not isinstance(edits, dict) or edits.keys() - {"title", "tags", "notes", "status"}:
            raise ValueError("Invalid metadata fields")
        for key, val in edits.items():
            if key == "tags":
                if not isinstance(val, list) or not all(isinstance(t, str) for t in val):
                    raise ValueError("Expected a list of tags")
            elif not isinstance(val, str) or (key == "status" and val not in STATUSES):
                raise ValueError(f"Invalid {key}")
        with self.lock:
            result = self._refresh(asset_id, edits)
            return next(row for row in result["assets"] if row["id"] == asset_id)
