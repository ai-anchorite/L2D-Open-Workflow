"""Synthetic Recipe A crops only. All writes go to a disposable task."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from core.align_face_parts import align_irises_inside_sclera
from core.mesh_builder import build_mesh_rig
from core.portrait_hd import attach_native, attached_native, valid_hd_size
from core.portrait_pipeline import run
from core.portrait_readiness import inspect_portrait
from core.portrait_tools import cmd_pack_rig, cmd_paste_crop
from tests.test_portrait_pipeline import fixture


class PortraitHDTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.task = Path(temp.name)
        self.layers = self.task / "layers"
        self.export = self.task / "export"
        self.bp = self.task / "rig_blueprint.json"
        self.layers.mkdir()
        (self.task / "raw_crops").mkdir()
        self.box = [21, 9, 61, 49]
        self.meta = dict(canvas=[90, 110], head_box=self.box, face_box=self.box, face_center_x=41)
        (self.task / "raw_crops/crop_meta.json").write_text(json.dumps(self.meta))
        self.parts = [
            dict(id="face_base", group="head", z_index=1, source_file="skin.png", mesh=[8, 8]),
            dict(id="mouth", group="face", z_index=2, source_file="lips.png",
                 pivot_mode="upper_lip", variants={"open": "open.png"}),
        ]
        self.blueprint()
        canvas = Image.new("RGBA", (90, 110))
        canvas.paste((128, 50, 10, 255), (22, 11, 57, 42))
        canvas.save(self.task / "original_clean.png")
        for name in ("skin.png", "lips.png", "open.png"):
            canvas.save(self.layers / name)

    def blueprint(self, **kwargs):
        self.bp.write_text(json.dumps(dict(character_id="synthetic", parts=self.parts, **kwargs)))

    def crop(self, name, n=120, rect=(2, 3, 29, 19)):
        # One-pixel stripes and varying alpha must survive in the high resolution export.
        y, x = np.indices((n, n))
        image = np.zeros((n, n, 4), dtype=np.uint8)
        l, t, r, b = (int(v * n / 40) for v in rect)
        image[t:b, l:r] = np.stack([x % 2 * 255, y % 255, x % 255, 140 + (x + y) % 110], -1)[t:b, l:r]
        Image.fromarray(image).save(self.task / name)
        return Image.fromarray(image)

    def paste(self, name, **kwargs):
        return cmd_paste_crop(self.task, self.task / name, "face_box", self.layers / name,
                              preserve_hd=True, **kwargs)

    def pack(self, **kwargs):
        cmd_pack_rig(self.task, self.bp, **kwargs)
        return build_mesh_rig(self.task)

    def test_native_detail_shared_variant_frame_and_unchanged_weights(self):
        src = {}
        for name, n, rect in (("skin.png", 120, (1, 2, 39, 39)), ("lips.png", 80, (8, 15, 30, 18)),
                              ("open.png", 160, (11, 16, 27, 36))):
            src[name] = self.crop(name, n, rect)
            self.paste(name)
        baseline = self.pack()
        self.assertNotIn("hd_file", baseline["parts"][0])
        hd = self.pack(preserve_hd=True)
        self.assertEqual(hd["bones"], baseline["bones"])
        for p, original, spec in zip(hd["parts"], baseline["parts"], self.parts):
            self.assertEqual({k: v for k, v in p.items() if not k.startswith("hd_")}, original)
            x, y, w, h = p["bounds"]
            files = [(spec["source_file"], p["hd_file"])]
            files += [(v, p["hd_variants"][k]) for k, v in spec.get("variants", {}).items()]
            for name, file in files:
                scale = src[name].width // 40
                left, top = (x - 21) * scale, (y - 9) * scale
                expected = src[name].crop((left, top, left + w * scale, top + h * scale))
                with Image.open(self.export / file) as image:
                    self.assertEqual(image.mode, "RGBA")
                    np.testing.assert_array_equal(np.asarray(image), np.asarray(expected))
            with Image.open(self.export / p["file"]) as normal:
                self.assertEqual(normal.size, (w, h))
        self.assertEqual(build_mesh_rig(self.task, write=False), hd)
        packed = inspect_portrait(self.task)["parts"]["mouth"]["packed"]
        self.assertEqual(packed["hd"]["status"], "ok")
        self.assertEqual(packed["hd_variants"]["open"]["status"], "ok")

    def test_split_pairs_branch_once_and_preserve_both_edges(self):
        image = self.crop("pair.png", 120, (3, 9, 11, 18))
        image.paste((4, 20, 235, 200), (85, 21, 111, 51))
        image.save(self.task / "pair.png")
        self.paste("pair.png", split_lr=("right.png", "left.png"))
        self.parts = [dict(id=f"eye_{side}_iris", group="face", z_index=i, source_file=file)
                      for i, (side, file) in enumerate((("R", "right.png"), ("L", "left.png")))]
        self.blueprint(preserve_hd=True)
        for i, p in enumerate(self.pack()["parts"]):
            x, y, w, h = p["bounds"]
            self.assertEqual(x < 41, i == 0)
            with Image.open(self.export / p["hd_file"]) as img:
                self.assertEqual(img.size, (3*w, 3*h))
                stamp = Image.new("RGBA", (120, 120))
                stamp.paste(img, ((x - 21) * 3, (y - 9) * 3))
                expected = image.copy()
                expected.paste((0, 0, 0, 0), ((1-i)*60, 0, (2-i)*60, 120))
                np.testing.assert_array_equal(np.asarray(stamp), np.asarray(expected))

    def test_cli_fractional_density_and_per_variant_fallback(self):
        self.crop("open.png", 93)
        tool = [sys.executable, "-B", str(ROOT / "core/portrait_tools.py")]
        common = ["--task-dir", str(self.task), "--preserve-hd"]
        subprocess.run(tool + ["paste-crop", *common, "--box-key", "face_box", "--crop-img",
                               str(self.task / "open.png"), "--out", str(self.layers / "open.png")],
                       capture_output=True, check=True)
        subprocess.run(tool + ["pack-rig", *common, "--blueprint", str(self.bp)], capture_output=True, check=True)
        p = build_mesh_rig(self.task)["parts"][1]
        self.assertNotIn("hd_file", p)
        with Image.open(self.export / p["hd_variants"]["open"]) as image:
            x, y, w, h = p["bounds"]
            self.assertEqual(image.size, (w*93//40, h*93//40))
            # Native crop begins near the left edge of the logical rectangle, including pad.
            first = image.getchannel("A").getbbox()
            self.assertAlmostEqual(x + first[0] * w / image.width, 23, delta=1)
            self.assertAlmostEqual(y + first[1] * h / image.height, 12, delta=1)

    def test_missing_changed_and_undersized_inputs_do_not_invent_hd(self):
        for name, size in (("skin.png", 40), ("lips.png", 29), ("open.png", 80)):
            self.crop(name, size)
            self.paste(name)
        result = self.pack(preserve_hd=True)
        self.assertTrue(all("hd_file" not in p for p in result["parts"]))
        self.assertIn("hd_variants", result["parts"][1])
        with Image.open(self.layers / "open.png") as im:
            changed = im.copy()
        changed.putpixel((37, 31), (11, 31, 61, 200))
        changed.save(self.layers / "open.png")
        self.assertNotIn("hd_variants", self.pack(preserve_hd=True)["parts"][1])
        self.paste("open.png")
        (self.layers / ".hd/open.png").unlink()
        self.assertNotIn("hd_variants", self.pack(preserve_hd=True)["parts"][1])

    def test_pipeline_receipt_verifies_native_input_and_rejects_stale_exports(self):
        task = self.task / "flow"
        task.mkdir()
        fixture(task)
        run(task, "plan")
        x, y, r, b = json.loads((task / "raw_crops/crop_meta.json").read_text())["face_box"]
        native = Image.new("RGBA", (2 * (r - x), 2 * (b - y)))
        ImageDraw.Draw(native).ellipse((2*(132-x), 2*(91-y), 2*(149-x), 2*(100-y)), fill="#70283c")
        native.save(task / "native.png")
        cmd_paste_crop(task, task / "native.png", "face_box", task / "layers/open.png", preserve_hd=True)
        run(task, "build", preserve_hd=True)
        export = task / "export"
        receipt = json.loads((export / "build_inputs.json").read_text())
        self.assertIn("layers/.hd/open.png", receipt)
        normal = json.loads((export / "rig.json").read_text())
        mesh = json.loads((export / "mesh_rig.json").read_text())
        self.assertEqual(normal["parts"][-1]["hd_variants"], mesh["parts"][-1]["hd_variants"])
        run(task, "build")  # A repeat uses the recorded mode, including the optional HD check.
        path = export / normal["parts"][-1]["hd_variants"]["open"]
        with Image.open(path) as im:
            changed = im.copy()
        changed.putpixel((1, 1), (0, 0, 255, 255))
        changed.save(path)
        with self.assertRaisesRegex(ValueError, "Stale HD export"):
            run(task, "poses")  # Reject before launching an external capture.
        with self.assertRaisesRegex(ValueError, "Stale HD export"):
            run(task, "build")
        (task / "layers/.hd/open.png").unlink()
        with self.assertRaisesRegex(ValueError, "Source or blueprint changed"):
            run(task, "poses")

    def test_no_false_hd_if_declared_texture_has_logical_size(self):
        self.crop("skin.png", 80)
        self.paste("skin.png")
        part = self.pack(preserve_hd=True)["parts"][0]
        with Image.open(self.export / part["file"]) as src:
            src.save(self.export / part["hd_file"])
        with self.assertRaisesRegex(ValueError, "HD RGBA"):
            build_mesh_rig(self.task)
        status = inspect_portrait(self.task)["parts"]["face_base"]["packed"]["hd"]["status"]
        self.assertEqual(status, "size_mismatch")
        Image.new("RGBA", (200, 95), (20, 110, 150, 255)).save(self.export / part["hd_file"])
        with self.assertRaisesRegex(ValueError, "matching aspect"):
            build_mesh_rig(self.task)
        self.assertFalse(valid_hd_size((120, 62), (40, 20)))
        self.assertTrue(valid_hd_size((120, 61), (40, 20)))

    def test_attach_existing_1x_without_editing_it_and_align_high_density_iris(self):
        self.parts = [dict(id="eye_R_sclera", group="face", source_file="white.png", z_index=1),
                      dict(id="eye_R_iris", group="face", source_file="iris.png", z_index=2)]
        self.blueprint()
        canvas = Image.new("RGBA", (90, 110), "white")
        canvas.paste("#245898", (43, 21, 52, 30))
        canvas.save(self.task / "original_clean.png")
        white = Image.new("RGBA", canvas.size)
        white.paste("white", (23, 12, 59, 42))
        white.save(self.layers / "white.png")
        iris = Image.new("RGBA", canvas.size)
        iris.paste("#245898", (27, 27, 38, 38))
        layer = self.layers / "iris.png"
        iris.save(layer)
        native = Image.new("RGBA", (120, 120))
        native.paste("#245898", (18, 54, 51, 87))
        native.putpixel((25, 60), (255, 255, 255, 255))
        original = layer.read_bytes()
        attach_native(layer, native, self.box)
        self.assertEqual(layer.read_bytes(), original)
        unchanged = self.pack(preserve_hd=True)
        self.assertEqual(layer.read_bytes(), original)
        self.assertIn("hd_file", unchanged["parts"][1])
        aligned = align_irises_inside_sclera(self.task)
        self.assertAlmostEqual(aligned["R"]["scale"], .8)
        retained, box = attached_native(layer)
        np.testing.assert_array_equal(np.asarray(retained), np.asarray(native))
        self.assertAlmostEqual(box[2] - box[0], 32, places=4)
        part = self.pack(preserve_hd=True)["parts"][1]
        x, y, w, h = part["bounds"]
        with Image.open(self.export / part["hd_file"]) as image:
            # Recover the marker's location via normalized UV, including center/edge offsets.
            alpha = np.array(image.getchannel("A"))
            ys, xs = np.where(alpha > 100)
            self.assertAlmostEqual(x + (xs.mean() + .5) / image.width * w, 47.5, delta=.25)
            self.assertAlmostEqual(y + (ys.mean() + .5) / image.height * h, 25.5, delta=.25)
            marker_y, marker_x = np.unravel_index(np.argmax(np.asarray(image)[:,:,0]), alpha.shape)
            self.assertAlmostEqual(x + (marker_x + .5)/image.width*w, 45.1, delta=.25)
            self.assertAlmostEqual(y + (marker_y + .5)/image.height*h, 22.83, delta=.25)


if __name__ == "__main__":
    unittest.main()
