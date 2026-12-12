"""Synthetic portrait and guide fixtures for the Python workflow."""
import json
import subprocess
from pathlib import Path
import sys
import tempfile
import unittest

import numpy as np
from PIL import Image, ImageDraw, PngImagePlugin

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from core.portrait_pipeline import run, write_json


def fixture(task, *, guides=False):
    size = (280, 400)
    (task / "layers").mkdir()
    original = Image.new("RGBA", size)
    seg = Image.new("RGB", size)
    depth = Image.new("L", size)
    parts = []
    def part(pid, group, box, color, tag, distance, variants=None):
        layer = Image.new("RGBA", size)
        ImageDraw.Draw(layer).ellipse(box, fill=color)
        ImageDraw.Draw(seg).ellipse(box, fill=tag)
        ImageDraw.Draw(depth).ellipse(box, fill=distance)
        layer.save(task / "layers" / (pid+".png"))
        original.alpha_composite(layer)
        row = dict(id=pid, group=group, parent="body" if group=="body" else "head", z_index=len(parts),
                   source_file=pid+".png", mesh=[3,3] if group=="body" else [1,1])
        if variants:
            row["variants"] = variants
            for name in variants.values():
                alternate = Image.new("RGBA",size)
                x,y,r,b=box
                ImageDraw.Draw(alternate).ellipse((x,y,r,b+6),fill="#70283c")
                alternate.save(task/"layers"/name)
        parts.append(row)
    part("body_torso","body",(65,85,215,380),"#41659a","#dd00ee",95)
    part("face_base","head",(89,24,190,119),"#ffd5ae","#ffcc99",160)
    for side,x in [("R",110),("L",153)]:
        part(f"eye_{side}_sclera","face",(x,60,x+17,73),"white","#ffcc99",165)
        parts[-1]["clip_children"] = True
        part(f"eye_{side}_iris","face",(x+4,62,x+12,71),"#245898","#ffcc99",170)
        parts[-1]["clip_to"] = f"eye_{side}_sclera"
        part(f"eye_{side}_lashes","face",(x,59,x+17,62),"#453844","#ffcc99",175,{"closed":side+"_closed.png"})
        part(f"brow_{side}","face",(x,51,x+16,54),"#534643","#ffcc99",178)
    part("mouth","face",(132,91,149,94),"#97465e","#ffcc99",180,{"open":"open.png"})
    original.save(task/"original_clean.png")
    run(task,"prepare")
    if guides:
        fg = np.asarray(original)[:,:,3]>0
        for name, img in [("part_seg",seg),("depth",depth),("clay",depth),("metalness",Image.new("L",size)),
                          ("bust_landmarks",Image.new("RGB",size))]:
            img.save(task/"stage0"/(name+".png"))
        slope = np.clip((np.indices(fg.shape)[1]-140)/160,-.8,.8)
        normals = np.stack((127.5*(1+slope),np.full(fg.shape,127.5),127.5*(1+np.sqrt(1-slope*slope))),axis=2)
        normals[~fg]=0
        Image.fromarray(normals.astype(np.uint8)).save(task/"stage0/normals.png")
    write_json(task/"rig_blueprint.json",dict(character_id="qa_fixture",parts=parts))


class PortraitFlowTests(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.task=Path(temp.name)
        fixture(self.task)

    def test_portable_task_and_clean_image(self):
        path = self.task / "input.png"
        info = PngImagePlugin.PngInfo()
        info.add_text("Comment", "synthetic source note")
        Image.new("RGBA", (32, 32), (0, 25, 255, 128)).save(path, pnginfo=info)
        cli = [sys.executable, "-B", str(ROOT / "core/init_task.py"), "--input", str(path),
               "--asset-id", "fixture", "--recipe", "recipe_a", "--tasks-root", str(self.task)]
        task = Path(json.loads(subprocess.check_output(cli))["task_dir"])
        meta = json.loads((task / "task_meta.json").read_text(encoding="utf-8"))
        self.assertNotIn("task_dir", meta)
        self.assertNotIn("source_path", meta)
        self.assertEqual(meta["original_clean"], "original_clean.png")
        self.assertEqual(meta["original_raw"], "original_raw.png")
        self.assertEqual((task / meta["original_raw"]).read_bytes(), path.read_bytes())
        with Image.open(task / meta["original_clean"]) as clean:
            self.assertNotIn("Comment", clean.info)
            self.assertEqual(clean.getpixel((0, 0)), (0, 25, 255, 128))

    def test_complete_and_missing_variant(self):
        run(self.task,"plan")
        run(self.task,"build")
        for name, schema in (("rig.json", "l2d_rig/1.0"), ("mesh_rig.json", "l2d_mesh_rig/2.0")):
            rig = json.loads((self.task / "export" / name).read_text(encoding="utf-8"))
            self.assertEqual(rig["schema"], schema)
            self.assertTrue(all((self.task / "export" / part["file"]).is_file() for part in rig["parts"]))
        qa = json.loads((self.task / "qa/qa_report.json").read_text(encoding="utf-8"))
        paths = [row["path"] for row in qa["layers"]] + list(qa["artifacts"].values())
        self.assertTrue(all(not Path(p).is_absolute() and (self.task / p).is_file() for p in paths))
        (self.task/"layers/open.png").unlink()
        with self.assertRaisesRegex(ValueError,"variant: open"):
            run(self.task,"layers")

    def test_stage0_core_guides_and_multi_ref_split_jobs(self):
        with tempfile.TemporaryDirectory() as tmp:
            task = Path(tmp)
            fixture(task, guides=True)
            stage0_jobs = json.loads((task / "stage0/stage0_jobs.json").read_text(encoding="utf-8"))
            self.assertEqual(set(stage0_jobs.keys()), {"clay", "part_seg"})
            for extra in ("depth.png", "normals.png", "metalness.png", "bust_landmarks.png"):
                (task / "stage0" / extra).unlink()
            run(task, "stage0")
            self.assertTrue((task / "qa/stage0_overview.png").is_file())
            self.assertTrue((task / "raw_crops/ref_face_clay.png").is_file())
            self.assertTrue((task / "raw_crops/ref_face_seg.png").is_file())
            run(task, "plan")
            jobs = json.loads((task / "stage0/split_jobs.json").read_text(encoding="utf-8"))
            eye_job = next(j for j in jobs if j["part"] == "eye_R_sclera" and j["state"] == "rest")
            self.assertEqual(eye_job["references"], [
                "raw_crops/ref_face_orig.png",
                "raw_crops/ref_face_clay.png",
                "raw_crops/ref_face_seg.png",
            ])
            self.assertIn("transparent RGBA layer", eye_job["prompt"])
            self.assertIn("viewer's LEFT", eye_job["prompt"])
            bp = task / "rig_blueprint.json"
            write_json(bp, {**json.loads(bp.read_text()), "split_background": "white"})
            run(task, "plan")
            white_jobs = json.loads((task / "stage0/split_jobs.json").read_text(encoding="utf-8"))
            self.assertIn("#FFFFFF", white_jobs[0]["prompt"])
            self.assertIn("defringe_rgba", white_jobs[0]["postprocess"])

    def test_depth_and_normal_errors(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.task=Path(tmp)
            fixture(self.task, guides=True)
            self.check_bad_guides()

    def check_bad_guides(self):
        bp=self.task/"rig_blueprint.json"
        spec=json.loads(bp.read_text())
        spec["occlusion_checks"]=[dict(front="face_base",back="body_torso",front_xy=[140,82],back_xy=[140,145])]
        write_json(bp,spec)
        p=self.task/"stage0/depth.png"
        im=np.array(Image.open(p))
        im[im>0]=255-im[im>0]
        Image.fromarray(im).save(p)
        with self.assertRaisesRegex(ValueError,"Depth samples"):
            run(self.task,"structure")
        (self.task/"stage0/normals.png").unlink()
        with self.assertRaisesRegex(ValueError,"normals"):
            run(self.task,"structure")


if __name__ == "__main__":
    unittest.main()
