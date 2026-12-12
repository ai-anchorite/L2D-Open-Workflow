"""Fresh Windows launch and portable server regression tests."""
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]


class LaunchTests(unittest.TestCase):
    def test_editor_imports_without_image_packages(self):
        # -S hides site packages, including OpenCV, Pillow and NumPy.
        child = subprocess.run(
            [sys.executable, "-B", "-S", "-c",
             "from workbench.server import create_server; create_server(port=0).server_close()"],
            cwd=ROOT, capture_output=True, text=True,
        )
        self.assertEqual(child.returncode, 0, child.stderr)

    def test_port_conflict_keeps_the_existing_listener(self):
        from workbench.server import create_server, launch_server
        with create_server(port=0) as first:
            with launch_server("127.0.0.1", first.server_port) as second:
                self.assertNotEqual(first.server_port, second.server_port)
                self.assertEqual(second.server_address[0], "127.0.0.1")
                self.assertEqual(first.socket.getsockname()[1], first.server_port)

    @unittest.skipUnless(os.name == "nt", "Windows launcher")
    def test_cmd_check_from_a_different_directory(self):
        with tempfile.TemporaryDirectory() as folder:
            base = Path(folder) / "工作台 (test)"
            dist = base / "workbench/web/dist"
            dist.mkdir(parents=True)
            for module in ("workbench", "core"):
                dest = base / module
                dest.mkdir(exist_ok=True)
                for src in (ROOT / module).glob("*.py"):
                    shutil.copyfile(src, dest / src.name)
            cmd = base / "Start-L2D-Workbench.cmd"
            shutil.copyfile(ROOT / cmd.name, cmd)
            env = dict(os.environ, L2D_NO_BROWSER="1")
            def check():
                return subprocess.run(
                    [os.environ["COMSPEC"], "/d", "/c", str(cmd), "--check"],
                    cwd=folder, env=env, capture_output=True, timeout=15,
                    stdin=subprocess.DEVNULL,
                )
            missing = check()
            self.assertNotEqual(missing.returncode, 0)
            self.assertIn(b"ZIP", missing.stdout + missing.stderr)
            (dist / "index.html").write_text('<script src="/assets/main.js"></script>')
            self.assertNotEqual(check().returncode, 0)
            (dist / "assets").mkdir()
            (dist / "assets/main.js").write_text("export {}")
            ready = check()
            self.assertEqual(ready.returncode, 0, (ready.stdout, ready.stderr))
            self.assertIn(b"OK", ready.stdout)
