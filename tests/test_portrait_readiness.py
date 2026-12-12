import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from core.portrait_readiness import inspect_portrait


class PortraitReadinessTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.task = Path(tmp.name)
        for folder in ("stage0", "layers", "export/parts"):
            (self.task / folder).mkdir(parents=True)
        self.image = Image.new("RGBA", (16, 16))
        self.image.putpixel((5, 5), (40, 80, 200, 255))
        self.image.save(self.task / "original_clean.png")

    def write(self, name, obj):
        (self.task / name).write_text(json.dumps(obj), encoding="utf-8")

    def test_optional_maps_and_unavailable_blueprint(self):
        self.image.save(self.task / "stage0/clay.png")
        Image.new("L", (8, 8)).save(self.task / "stage0/depth.png")
        result = inspect_portrait(self.task)
        self.assertEqual(result["stage0"]["clay"]["status"], "ok")
        self.assertEqual(result["stage0"]["clay"]["content"], "unverified")
        self.assertEqual(result["stage0"]["depth"]["status"], "size_mismatch")
        self.assertEqual(result["stage0"]["normals"]["status"], "missing")
        self.assertEqual(result["occlusion"]["declaration"], "unverified")
        self.assertEqual(result["features"]["mouth"]["status"], "unverified")

    def test_part_files_and_missing_variant_before_binding(self):
        self.image.save(self.task / "layers/mouth.png")
        self.write("rig_blueprint.json", {"parts": [
            dict(id="mouth", source_file="mouth.png", variants={"open": "open.png"}),
            dict(id="arm_L", source_file="arm.png"), dict(id="arm_R", source_file="../original_clean.png")]})
        result = inspect_portrait(self.task)
        self.assertEqual(result["occlusion"]["declaration"], "undeclared")
        self.assertEqual(result["features"]["mouth"], {"status": "ok", "open": "missing"})
        self.assertEqual(result["features"]["arm_L"]["status"], "missing")
        self.assertEqual(result["features"]["arm_R"]["status"], "invalid_path")
        self.assertEqual(result["features"]["eye_R_iris"]["status"], "undeclared")
        self.assertIsNone(result["summary"]["packed_parts"])

    def test_active_slot_weights_and_cli_are_read_only(self):
        self.image.save(self.task / "export/parts/arm.png")
        mesh = dict(vertices=[0, 0, 16, 0, 0, 16], uvs=[0, 0, 1, 0, 0, 1], triangles=[0, 1, 2],
                    bone_ids=["S", "T"], skin_indices=[0, 1, 0, 0] * 3, skin_weights=[.5, .5, 0, 0] * 3,
                    deform_mode="lbs")
        mesh["skin_weights"][0] = 0
        self.write("export/mesh_rig.json", dict(canvas=[16, 16], bones=[{"id": "S"}, {"id": "T"}],
            parts=[dict(id="arm_R", bounds=[0, 0, 16, 16], file="parts/unselected.png")],
            active_slots={"pose": "alternate"}, slot_groups=[dict(id="pose", options=[
                dict(id="default", parts={}),
                dict(id="alternate", parts={"arm_R": dict(file="parts/arm.png", mesh=mesh)})])]))
        before = {p: p.read_bytes() for p in self.task.rglob("*") if p.is_file()}
        cmd = [sys.executable, "-B", str(ROOT / "core/portrait_readiness.py"), "--task-dir", str(self.task)]
        result = json.loads(subprocess.check_output(cmd))
        self.assertEqual({p: p.read_bytes() for p in self.task.rglob("*") if p.is_file()}, before)
        self.assertEqual(result["features"]["arm_R"]["status"], "ok")
        self.assertEqual(result["parts"]["arm_R"]["mesh"]["unnormalized_vertices"], 1)
        self.assertEqual(result["parts"]["arm_R"]["mesh"]["blended_vertices"], 2)
        self.assertEqual(result["summary"]["invalid_meshes"], 1)
        report = self.task / "report.json"
        subprocess.run(cmd + ["--out", str(report)], check=True)
        self.assertEqual(result, json.loads(report.read_text("utf-8")))
        self.assertNotEqual(subprocess.run(cmd + ["--out", str(report)], capture_output=True).returncode, 0)


if __name__ == "__main__":
    unittest.main()
