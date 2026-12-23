"""Tests for Phase 2 pluggable AI layer extractors (Gemini BYOK + Local ComfyUI)."""

import base64
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
import json
from pathlib import Path
import tempfile
import threading
import time
import unittest
import urllib.request

import numpy as np
from PIL import Image, ImageDraw

from core.extractors.base import (
    ExtractionJob,
    JobManager,
    floodfill_white_bg_to_rgba,
    load_settings,
    mask_settings,
    save_settings,
)
from core.extractors.comfyui_extractor import probe_comfyui, run_comfyui_extraction
from core.extractors.gemini_extractor import run_gemini_extraction
from core.task_import import create_task, get_task_setup
from workbench.server import create_server


def _png_bytes(size=(160, 240), box=(40, 40, 120, 120), fill=(200, 120, 140, 255), bg=(0, 0, 0, 0)) -> bytes:
    im = Image.new("RGBA", size, bg)
    draw = ImageDraw.Draw(im)
    draw.rectangle(box, fill=fill)
    buf = BytesIO()
    im.save(buf, format="PNG")
    return buf.getvalue()


def _png_b64(**kwargs) -> str:
    return "data:image/png;base64," + base64.b64encode(_png_bytes(**kwargs)).decode("ascii")


class ExtractorTests(unittest.TestCase):
    def test_white_bg_floodfill_preserves_interior_white_sclera(self):
        # Solid white backdrop with a dark outline ring containing pure white sclera inside.
        im = Image.new("RGB", (64, 64), (255, 255, 255))
        draw = ImageDraw.Draw(im)
        draw.rectangle((16, 16, 48, 48), fill=(255, 255, 255), outline=(25, 25, 35), width=4)
        rgba = floodfill_white_bg_to_rgba(im)
        arr = np.asarray(rgba)
        # Exterior corner must be transparent; interior white center must remain opaque.
        self.assertEqual(int(arr[2, 2, 3]), 0)
        self.assertEqual(int(arr[32, 32, 3]), 255)

    def test_settings_persistence_and_masking(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            saved = save_settings(root, {
                "comfyui_url": "http://127.0.0.1:8199/",
                "gemini_model": "gemini-3-pro-image-preview",
                "gemini_api_key": "AIzaSyTestSecretKey1234",
            })
            self.assertEqual(saved["comfyui_url"], "http://127.0.0.1:8199")
            masked = mask_settings(load_settings(root))
            self.assertTrue(masked["has_gemini_key"])
            self.assertNotIn("TestSecret", masked["gemini_key_hint"])
            self.assertEqual(masked["gemini_model"], "gemini-3-pro-image-preview")

            # Clearing key removes it cleanly
            save_settings(root, {"gemini_api_key": ""})
            cleared = mask_settings(load_settings(root))
            self.assertEqual(cleared["gemini_key_source"], "env" if cleared["has_gemini_key"] else "none")

    def test_gemini_portrait_extraction_and_single_part_retry(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            task = create_task(
                root,
                recipe="recipe_a",
                title="AI Portrait",
                master_b64=_png_b64(size=(256, 384), box=(60, 40, 196, 350), fill=(180, 140, 210, 255)),
            )
            calls: list[str] = []

            def fake_gemini(*, api_key, model, prompt, ref_image, aspect_ratio=None, timeout=120):
                calls.append(prompt)
                # Return a solid white background image with a colored shape matching ref size.
                w, h = ref_image.size
                im = Image.new("RGB", (w, h), (255, 255, 255))
                draw = ImageDraw.Draw(im)
                draw.rectangle((w // 4, h // 4, 3 * w // 4, 3 * h // 4), fill=(90, 150, 220))
                return im.convert("RGBA")

            job = ExtractionJob(id="j1", task_id=task.name, backend="gemini")
            res = run_gemini_extraction(
                task,
                job,
                api_key="test-key",
                only_parts=["body_torso", "face_base", "mouth"],
                call_fn=fake_gemini,
            )
            self.assertEqual(res["count"], 3)
            self.assertEqual(len(calls), 3)
            setup = get_task_setup(task)
            files = {r["file"] for r in setup["layers"]}
            self.assertEqual(files, {"body_torso.png", "face_base.png", "mouth.png"})
            self.assertTrue((task / "rig_blueprint.json").is_file())

    def test_comfyui_probe_and_qwen_layered_extraction(self):
        # Local mock ComfyUI server implementing system_stats, object_info, upload, prompt, history, view.
        layer_png = _png_bytes(size=(160, 90), box=(20, 15, 140, 75), fill=(70, 130, 210, 255))

        class MockComfy(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def _json(self, obj, code=200):
                raw = json.dumps(obj).encode("utf-8")
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def do_GET(self):
                if self.path == "/system_stats":
                    return self._json({"devices": [{"name": "AMD Radeon RX 9070 XT", "type": "cuda"}]})
                if self.path.startswith("/object_info/EmptyQwenImageLayeredLatentImage"):
                    return self._json({"EmptyQwenImageLayeredLatentImage": {"input": {"required": {}}}})
                if self.path.startswith("/object_info/UNETLoader"):
                    return self._json({"UNETLoader": {"input": {"required": {"unet_name": [["qwen_image_layered_fp8.safetensors"]]}}}})
                if self.path.startswith("/object_info/CLIPLoader"):
                    return self._json({"CLIPLoader": {"input": {"required": {"clip_name": [["qwen_2.5_vl_7b_fp8.safetensors"]]}}}})
                if self.path.startswith("/object_info/VAELoader"):
                    return self._json({"VAELoader": {"input": {"required": {"vae_name": [["qwen_image_vae.safetensors"]]}}}})
                if self.path.startswith("/object_info/"):
                    return self._json({})
                if self.path.startswith("/history/mock-prompt-1"):
                    return self._json({
                        "mock-prompt-1": {
                            "status": {"status_str": "success"},
                            "outputs": {
                                "12": {
                                    "images": [
                                        {"filename": "comp_0.png", "subfolder": "", "type": "output"},
                                        {"filename": "layer_1.png", "subfolder": "", "type": "output"},
                                        {"filename": "layer_2.png", "subfolder": "", "type": "output"},
                                    ]
                                }
                            },
                        }
                    })
                if self.path.startswith("/view?"):
                    self.send_response(200)
                    self.send_header("Content-Type", "image/png")
                    self.send_header("Content-Length", str(len(layer_png)))
                    self.end_headers()
                    self.wfile.write(layer_png)
                    return
                self.send_response(404)
                self.end_headers()

            def do_POST(self):
                length = int(self.headers.get("Content-Length", 0))
                _ = self.rfile.read(length)
                if self.path == "/upload/image":
                    return self._json({"name": "uploaded.png"})
                if self.path == "/prompt":
                    return self._json({"prompt_id": "mock-prompt-1"})
                self.send_response(404)
                self.end_headers()

        comfy = ThreadingHTTPServer(("127.0.0.1", 0), MockComfy)
        t = threading.Thread(target=comfy.serve_forever, daemon=True)
        t.start()
        comfy_url = f"http://127.0.0.1:{comfy.server_port}"
        try:
            probe = probe_comfyui(comfy_url)
            self.assertTrue(probe["reachable"])
            self.assertIn("9070 XT", probe["device"])
            self.assertTrue(probe["workflows"]["qwen_layered"])
            self.assertFalse(probe["workflows"]["seethrough"])

            with tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                task = create_task(
                    root,
                    recipe="recipe_c",
                    title="Sunset Cliffs",
                    master_b64=_png_b64(size=(320, 180), box=(0, 0, 320, 180), fill=(60, 80, 130, 255)),
                )
                job = ExtractionJob(id="j2", task_id=task.name, backend="comfyui")
                res = run_comfyui_extraction(task, job, comfyui_url=comfy_url, workflow="qwen_layered", layers=2)
                # Skipped index 0 composite -> 2 extracted layers
                self.assertEqual(res["count"], 2)
                self.assertTrue((task / "scene_config.json").is_file())
                setup = get_task_setup(task)
                self.assertEqual(len(setup["layers"]), 2)
                self.assertEqual(setup["layers"][0]["width"], setup["canvas"][0])
                self.assertEqual(setup["layers"][0]["height"], setup["canvas"][1])
        finally:
            comfy.shutdown()
            comfy.server_close()

    def test_server_extractor_status_and_settings_endpoints(self):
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
                    with urllib.request.urlopen(req, timeout=15) as resp:
                        return resp.status, json.loads(resp.read().decode("utf-8"))

                code, status = call("/api/extractors/status")
                self.assertEqual(code, 200)
                self.assertIn("settings", status)
                self.assertGreaterEqual(len(status["gemini_models"]), 2)

                code, patched = call("/api/extractors/settings", "PATCH", {
                    "comfyui_url": "http://127.0.0.1:8189",
                    "gemini_model": "gemini-2.5-flash-image",
                })
                self.assertEqual(code, 200)
                self.assertEqual(patched["settings"]["comfyui_url"], "http://127.0.0.1:8189")
            finally:
                server.shutdown()
                server.server_close()


if __name__ == "__main__":
    unittest.main()
