"""Tests for in-browser task creation, PSD/PNG layer import, heuristic mapping, and 1-click build."""

import base64
from io import BytesIO
import json
from pathlib import Path
import tempfile
import threading
import unittest
import urllib.request

from PIL import Image, ImageDraw
from psd_tools import PSDImage
from psd_tools.api.layers import PixelLayer

from core.task_import import (
    build_task,
    create_task,
    delete_task,
    get_task_setup,
    suggest_portrait_blueprint,
    upload_task_layers,
)
from workbench.server import create_server, validate_rig, validate_scene_config


def _png_b64(size=(160, 240), box=(40, 40, 120, 120), color=(220, 140, 110, 255)) -> str:
    im = Image.new("RGBA", size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(im)
    draw.rectangle(box, fill=color)
    buf = BytesIO()
    im.save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def _sample_psd_b64() -> str:
    psd = PSDImage.new("RGBA", (160, 240), color=(0, 0, 0, 0))
    specs = [
        ("body_torso", (36, 100, 124, 224), (80, 120, 210, 255)),
        ("face_base", (50, 24, 110, 96), (255, 215, 185, 255)),
        ("eye_L_sclera", (84, 48, 100, 62), (255, 255, 255, 255)),
        ("eye_L_iris", (88, 50, 96, 60), (40, 120, 220, 255)),
        ("eye_L_lashes", (83, 46, 101, 52), (30, 25, 35, 255)),
        ("eye_L_closed", (83, 55, 101, 59), (30, 25, 35, 255)),
        ("mouth", (70, 74, 90, 82), (210, 90, 105, 255)),
        ("mouth_open", (70, 72, 90, 86), (175, 55, 75, 255)),
        ("hair_bangs", (44, 16, 116, 56), (45, 70, 130, 255)),
    ]
    for name, (x1, y1, x2, y2), rgba in specs:
        patch = Image.new("RGBA", (x2 - x1, y2 - y1), rgba)
        layer = PixelLayer.frompil(patch, psd, layer_name=name, top=y1, left=x1)
        psd.append(layer)
    buf = BytesIO()
    psd.save(buf)
    return base64.b64encode(buf.getvalue()).decode("ascii")


class TaskImportTests(unittest.TestCase):
    def test_heuristic_portrait_mapping_attaches_variants_and_clips(self):
        files = [
            "01_back_hair.png",
            "02_body_torso.png",
            "03_face_base.png",
            "04_eye_L_sclera.png",
            "05_eye_L_iris.png",
            "06_eye_L_lashes.png",
            "07_eye_L_closed.png",
            "08_mouth.png",
            "09_mouth_open.png",
            "10_hair_bangs.png",
        ]
        bp = suggest_portrait_blueprint(files, "hero", "Hero")
        by_id = {p["id"]: p for p in bp["parts"]}
        self.assertEqual(by_id["eye_L_iris"]["clip_to"], "eye_L_sclera")
        self.assertTrue(by_id["eye_L_sclera"]["clip_children"])
        self.assertEqual(by_id["eye_L_lashes"]["variants"]["closed"], "07_eye_L_closed.png")
        self.assertEqual(by_id["mouth"]["variants"]["open"], "09_mouth_open.png")
        self.assertEqual(by_id["mouth"]["pivot_mode"], "upper_lip")

    def test_psd_import_and_portrait_build(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            task = create_task(
                root,
                recipe="recipe_a",
                title="PSD Companion",
                psd_b64=_sample_psd_b64(),
            )
            setup = get_task_setup(task)
            self.assertEqual(setup["canvas"], [160, 240])
            self.assertEqual(len(setup["layers"]), 9)
            self.assertTrue(setup["ready"])

            result = build_task(task, validate_rig=validate_rig)
            self.assertTrue(result["ok"])
            self.assertTrue((task / "export/rig.json").is_file())
            self.assertTrue((task / "export/mesh_rig.json").is_file())

    def test_rig_and_cutscene_create_build_and_delete(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            # Recipe B: skeletal rig
            rig_task = create_task(
                root,
                recipe="recipe_b",
                title="Test Bot",
                layers=[
                    {"filename": "torso.png", "data_b64": _png_b64((160, 160), (40, 40, 120, 120), (100, 150, 200, 255))},
                    {"filename": "arm.png", "data_b64": _png_b64((160, 160), (100, 60, 148, 100), (220, 160, 80, 255))},
                ],
            )
            rig_res = build_task(rig_task)
            self.assertTrue(rig_res["ok"])
            self.assertTrue((rig_task / "export/rig_project.json").is_file())

            # Recipe C: 2.5D parallax cutscene
            scene_task = create_task(
                root,
                recipe="recipe_c",
                title="Test Vista",
                layers=[
                    {"filename": "01_sky.png", "data_b64": _png_b64((320, 180), (0, 0, 320, 180), (40, 60, 110, 255))},
                    {"filename": "02_arch.png", "data_b64": _png_b64((320, 180), (60, 20, 260, 180), (180, 140, 100, 255))},
                ],
            )
            scene_res = build_task(scene_task, validate_scene_config=validate_scene_config)
            self.assertTrue(scene_res["ok"])
            self.assertTrue((scene_task / "scene_config.json").is_file())

            delete_task(root, scene_task.name)
            self.assertFalse(scene_task.exists())

    def test_http_endpoints_create_upload_build_delete(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            server = create_server("127.0.0.1", 0, root_dir=root)
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            base = f"http://127.0.0.1:{server.server_port}"
            try:
                def call(path, method="GET", payload=None):
                    data = json.dumps(payload).encode("utf-8") if payload is not None else None
                    headers = {"Content-Type": "application/json"} if data is not None else {}
                    req = urllib.request.Request(base + path, data=data, headers=headers, method=method)
                    with urllib.request.urlopen(req, timeout=30) as resp:
                        return resp.status, json.loads(resp.read().decode("utf-8"))

                # 1. Create single-image portrait task
                code, created = call("/api/tasks", "POST", {
                    "recipe": "recipe_a",
                    "title": "Single Master",
                    "master_b64": _png_b64(),
                    "master_filename": "hero.png",
                })
                self.assertEqual(code, 201)
                tid = created["asset"]["id"]
                self.assertEqual(created["setup"]["layers"], [])

                # 2. Upload layers afterward
                code, up = call(f"/api/asset/{tid}/layers", "POST", {
                    "layers": [
                        {"filename": "body_torso.png", "data_b64": _png_b64((160, 240), (40, 100, 120, 220))},
                        {"filename": "face_base.png", "data_b64": _png_b64((160, 240), (52, 24, 108, 96), (255, 220, 190, 255))},
                    ]
                })
                self.assertEqual(code, 200)
                self.assertEqual(len(up["setup"]["layers"]), 2)

                # 3. Build portrait mesh rig
                code, built = call(f"/api/asset/{tid}/build", "POST", {
                    "blueprint": up["setup"]["suggested_blueprint"],
                })
                self.assertEqual(code, 200)
                self.assertTrue(built["asset"]["has_mesh_rig"])

                # 4. Delete via API
                code, deleted = call(f"/api/library/{tid}", "DELETE")
                self.assertEqual(code, 200)
                self.assertEqual(deleted["deleted"], tid)
                code, lib = call("/api/library")
                self.assertEqual(lib["assets"], [])
            finally:
                server.shutdown()
                server.server_close()


if __name__ == "__main__":
    unittest.main()
