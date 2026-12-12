import json
from pathlib import Path
import sys
import tempfile
import unittest

from PIL import Image, PngImagePlugin
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from core.portrait_detail import attach_details


class PortraitDetail(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.task = Path(temp.name)
        self.source = self.task / "native"
        self.source.mkdir()
        self.export = self.task / "export"
        self.export.mkdir()
        self.part = {"id": "hair", "bounds": [11, 37, 25, 32], "file": "parts/hair.png",
                     "variants": {"closed": "parts/alternate.png"},
                     "mesh": {"deform_mode": "lbs", "skin_weights": [.13, .87]}}
        for name in ("rig.json", "mesh_rig.json"):
            (self.export/name).write_text(json.dumps({"parts": [self.part]}), encoding="utf8")

    def art(self, name, size=(100, 128)):
        info = PngImagePlugin.PngInfo()
        info.add_text("Comment", "synthetic source note")
        Image.new("RGBA", size, (255, 120, 0, 255)).save(self.source/name, pnginfo=info)

    def test_detail_and_backing_keep_registration_and_tuning(self):
        self.art("hair.png")
        self.art("alternate.png", (50, 64))
        self.art("hair_underlay.png", (25, 32))
        self.assertEqual(len(attach_details(self.task)), 3)
        for name in ("rig.json", "mesh_rig.json"):
            p = json.loads((self.export/name).read_text(encoding="utf8"))["parts"][0]
            for k, v in self.part.items():
                self.assertEqual(p[k], v)
            for file in (p["hd_file"], p["hd_variants"]["closed"], p["underlay_file"]):
                with Image.open(self.export / file) as exported:
                    self.assertNotIn("Comment", exported.info)
                    self.assertEqual(exported.getpixel((0, 0)), (255, 120, 0, 255))

    def test_invalid_detail_does_not_change_existing_rigs(self):
        self.art("hair.png")
        self.art("alternate.png", (75, 128))
        with self.assertRaises(ValueError):
            attach_details(self.task)
        self.assertFalse((self.export/"parts").exists())
        for name in ("rig.json", "mesh_rig.json"):
            self.assertEqual(json.loads((self.export/name).read_text(encoding="utf8")), {"parts": [self.part]})

    def test_rejects_wrong_size_or_unknown_backing(self):
        self.art("hair_underlay.png", (26, 32))
        with self.assertRaises(ValueError):
            attach_details(self.task)
        self.art("hair_underlay.png", (25, 32))
        self.art("other.png")
        with self.assertRaises(ValueError):
            attach_details(self.task)


if __name__ == "__main__":
    unittest.main()
