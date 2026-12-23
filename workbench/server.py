"""Serve the local L2D workbench API and compiled SPA."""
import argparse
import base64
import errno
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import math
import mimetypes
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import sys
from threading import RLock
from urllib.parse import quote, unquote
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
if __package__ in (None, ""):
    sys.path.insert(0, str(ROOT))

from core.rig_io import SCHEMA, atomic_bytes, read_json, write_json
from core.rig_project_builder import build_rig_project, finite, validate_rig_project
from workbench.library_store import LibraryStore


def _task_import():
    # Keep server.py importable with stdlib only for prebuilt release checks.
    try:
        from core import task_import
    except ImportError as exc:
        raise ValueError(
            "Asset import requires image processing packages. "
            "Run uv pip install -r requirements.txt and restart."
        ) from exc
    return task_import


def _extractors():
    try:
        from core import extractors
    except ImportError as exc:
        raise ValueError(
            "AI layer extraction requires image processing packages. "
            "Run uv pip install -r requirements.txt and restart."
        ) from exc
    return extractors

ORIGINS = {"http://127.0.0.1:5173", "http://localhost:5173"}


def build_mesh_rig(task, *, write=True):
    # Existing projects and the web editor need only the standard library.
    try:
        from core.mesh_builder import build_mesh_rig as build
    except ImportError as exc:
        raise ValueError("Mesh generation needs image processing packages. "
                         "Run python -m pip install -r requirements.txt and restart.") from exc
    return build(task, write=write)


def safe_path(base, *parts):
    for part in parts:
        if (not part or part.endswith((" ", ".")) or any(c in part for c in '\\/:*?"<>|')
                or any(ord(c) < 32 for c in part)
                or (hasattr(os.path, "isreserved") and os.path.isreserved(part))):
            raise PermissionError("Invalid path component")
    path = base.joinpath(*parts).resolve()
    if not path.is_relative_to(base):
        raise PermissionError("Path outside workspace")
    return path


def validate_rig(rig):
    if not isinstance(rig, dict) or rig.get("schema") != SCHEMA:
        raise ValueError("Expected mesh rig schema 2.0")
    def numbers(value, length):
        return (isinstance(value, list) and len(value) == length
                and all(type(x) in (float, int) and math.isfinite(x) for x in value))

    if not numbers(rig.get("canvas"), 2) or min(rig["canvas"]) <= 0:
        raise ValueError("Invalid canvas")
    known = set()
    if not isinstance(rig.get("bones"), list) or not rig["bones"]:
        raise ValueError("Missing skeleton")
    for bone in rig["bones"]:
        if (not isinstance(bone, dict) or not isinstance(bone.get("id"), str) or bone["id"] in known
                or bone.get("parent") not in (None, "", *known)
                or not all(numbers(bone.get(key), 2) for key in ("head", "tail"))):
            raise ValueError("Invalid bone hierarchy")
        known.add(bone["id"])
    def check_mesh(mesh):
        if not isinstance(mesh, dict) or not isinstance(mesh.get("vertices"), list):
            raise ValueError("Missing part mesh")
        n = len(mesh["vertices"]) // 2
        ids, tri = mesh.get("bone_ids"), mesh.get("triangles")
        if (n < 3 or not numbers(mesh["vertices"], 2*n) or not numbers(mesh.get("uvs"), 2*n)
                or not all(0 <= u <= 1 for u in mesh["uvs"])
                or not isinstance(ids, list) or not ids or not all(isinstance(i, str) and i in known for i in ids)
                or not isinstance(tri, list) or not tri or len(tri) % 3
                or not all(type(i) is int and 0 <= i < n for i in tri)):
            raise ValueError("Invalid mesh geometry or bindings")
        idx, weights = mesh.get("skin_indices"), mesh.get("skin_weights")
        if (not isinstance(idx, list) or len(idx) != 4*n
                or not all(type(i) is int and 0 <= i < len(ids) for i in idx)
                or not numbers(weights, 4*n) or min(weights) < 0
                or any(abs(sum(weights[i:i+4])-1) > .0001 for i in range(0, 4*n, 4))):
            raise ValueError("Invalid skin weights")

    if not isinstance(rig.get("parts"), list) or not rig["parts"]:
        raise ValueError("Missing parts")
    for part in rig["parts"]:
        check_mesh(part.get("mesh") if isinstance(part, dict) else None)
    if "slot_groups" in rig and rig["slot_groups"] is not None:
        if not isinstance(rig["slot_groups"], list):
            raise ValueError("Invalid slot_groups")
        for group in rig["slot_groups"]:
            if not isinstance(group, dict) or not isinstance(group.get("options"), list):
                raise ValueError("Invalid slot group")
            for opt in group["options"]:
                if not isinstance(opt, dict) or not isinstance(opt.get("parts"), dict):
                    raise ValueError("Invalid slot option")
                for ov in opt["parts"].values():
                    if isinstance(ov, dict) and ov.get("mesh") is not None:
                        check_mesh(ov["mesh"])


def run_qa(task, recipe):
    cmd = [sys.executable, str(ROOT / "core/qa_verify.py"), "--task-dir", str(task)]
    if recipe in ("recipe_a", "recipe_b"):
        cmd.append("--all-transparent")
    report = task / "qa/qa_report.json"
    if report.is_file() and not (task / "rig_blueprint.json").is_file():
        order = [row["file"] for row in read_json(report).get("layers", [])]
        if order and all(safe_path(task / "layers", name).is_file() for name in order):
            cmd.extend(["--order", *order])
    proc = subprocess.run(cmd, capture_output=True, encoding="utf-8",
                          env={**os.environ, "PYTHONIOENCODING": "utf-8"})
    # Gate failures exit 1 and still produce a complete report.
    if proc.returncode in (0, 1) and proc.stdout.strip():
        return json.loads(proc.stdout)
    raise ValueError(proc.stderr.strip() or "QA did not produce a report")


def godot_console():
    path = os.environ.get("L2D_GODOT_CONSOLE") or shutil.which("godot")
    if path and Path(path).is_file():
        return str(path)
    raise OSError("Set L2D_GODOT_CONSOLE to the Godot executable.")


def run_pipeline(args):
    proc = subprocess.run(args, capture_output=True, encoding="utf-8-sig", errors="replace",
                          env={**os.environ, "PYTHONIOENCODING": "utf-8"})
    if proc.returncode or "SCRIPT ERROR:" in proc.stderr or "ERROR:" in proc.stderr:
        raise OSError((proc.stderr or proc.stdout or f"Process exited {proc.returncode}")[-3000:])
    return proc.stdout


def export_godot(runtime, project_file, project):
    asset_id = project["asset_id"]
    parts = safe_path(runtime, "assets", asset_id, "parts")
    parts.mkdir(parents=True, exist_ok=True)
    source = safe_path(project_file.parent, "parts")
    textures = {file.name: safe_path(source, file.name) for file in source.glob("*.png")}
    for part in project["parts"]:
        if Path(part["file"]).name not in textures:
            raise ValueError(f"Missing texture {part['file']}")
    needs_import = False
    for name, file in textures.items():
        target = safe_path(parts, name)
        sidecar = safe_path(parts, name + ".import")
        src = file.stat()
        dst = target.stat() if target.is_file() else None
        if dst is None or (src.st_size, src.st_mtime_ns) != (dst.st_size, dst.st_mtime_ns):
            shutil.copy2(file, target)
            # An existing import describes the old pixels. Invalidate it before the batch import.
            sidecar.unlink(missing_ok=True)
        needs_import |= not sidecar.is_file()
    godot = [godot_console(), "--path", str(runtime)]
    if needs_import:
        run_pipeline([*godot, "--headless", "--import", "--quit"])
    filename = asset_id + "_rig.tscn"
    dest = safe_path(runtime, "exports", filename)
    res = "res://exports/" + filename
    run_pipeline([*godot, "--headless", "--script", "res://addons/l2d_kit/rig_importer.gd", "--",
                  "--rig-project", str(project_file), "--res-parts", f"res://assets/{asset_id}/parts", "--out", res])
    return dict(ok=True, tscn=str(dest), res_path=res, clips=list(project["clips"]))


def bake_spritesheet(runtime, task, path, project, options):
    if not isinstance(options, dict):
        raise ValueError("Expected bake options")
    clip = options.get("clip")
    if not isinstance(clip, str) or clip not in project["clips"]:
        raise ValueError("Unknown clip")
    frames = safe_path(task, "export", "frames", clip)
    fps = options.get("fps", 24)
    scale = options.get("scale", .64)
    size = options.get("size", "1280x960")
    anchor = options.get("anchor", "0.45,0.89")
    if type(fps) is not int or fps <= 0 or not finite(scale) or scale <= 0:
        raise ValueError("Expected positive fps and scale")
    if not isinstance(size, str) or not re.fullmatch(r"[1-9]\d*x[1-9]\d*", size):
        raise ValueError("Expected WIDTHxHEIGHT")
    if not isinstance(anchor, str) or len(anchor.split(",")) != 2 or not all(
            math.isfinite(float(v)) for v in anchor.split(",")):
        raise ValueError("Expected finite anchor x,y")
    scene = export_godot(runtime, path, project)
    sheets = safe_path(task, "export", "spritesheet")
    qa = safe_path(task, "qa", f"baked_{clip}_contact.png")
    frames.parent.mkdir(parents=True, exist_ok=True)
    # Stage both tools' outputs so failed bakes preserve the last successful bake.
    with TemporaryDirectory(dir=frames.parent) as tmp:
        stage = Path(tmp)
        run_pipeline([godot_console(), "--path", str(runtime), "--resolution", "640x480", "--script",
                      "res://addons/l2d_kit/frame_baker.gd", "--", "--scene", scene["res_path"],
                      "--anim", clip, "--fps", str(fps), "--size", size, "--scale", str(scale),
                      "--anchor", anchor, "--out", str(stage / "frames")])
        result = json.loads(run_pipeline([sys.executable, str(ROOT / "core/pack_spritesheet.py"),
                            "--frames-dir", str(stage / "frames"), "--out-dir", str(stage),
                            "--anim", clip, "--fps", str(fps), "--qa-contact", str(stage / qa.name)]))
        frames.mkdir(exist_ok=True)
        for old in frames.glob("*.png"):
            safe_path(frames, old.name).unlink()
        for file in (stage / "frames").iterdir():
            file.replace(safe_path(frames, file.name))
        sheets.mkdir(parents=True, exist_ok=True)
        qa.parent.mkdir(parents=True, exist_ok=True)
        response = {k: result[k] for k in ("frame_count", "grid", "cell_size", "sheet_size")}
        for key in ("sheet", "manifest", "qa_contact"):
            file = Path(result[key])
            target = qa if key == "qa_contact" else safe_path(sheets, file.name)
            file.replace(target)
            response[key + "_url"] = "/files/" + quote(task.name) + "/" + quote(target.relative_to(task).as_posix())
    return dict(ok=True, clip=clip, **response)


def validate_scene_config(cfg, task):
    if not isinstance(cfg, dict):
        raise ValueError("Expected scene_config object")
    for k in ("width", "height", "fps"):
        if type(cfg.get(k)) is not int or cfg[k] <= 0:
            raise ValueError(f"Expected positive integer {k}")
    for k in ("duration", "focal_length", "base_zoom"):
        if not finite(cfg.get(k)) or cfg[k] <= 0:
            raise ValueError(f"Expected positive number {k}")
    if not finite(cfg.get("vignette", 0.0)) or not 0 <= cfg.get("vignette", 0.0) <= 1:
        raise ValueError("Expected vignette in [0, 1]")
    layers_dir = safe_path(task, cfg.get("layers_dir", "layers"))
    safe_path(task, cfg.get("output_dir", "export"))
    safe_path(task, cfg.get("qa_dir", "qa"))
    out_name = cfg.get("output_name", "parallax_25d_60fps.mp4")
    if not isinstance(out_name, str) or not out_name.lower().endswith(".mp4"):
        raise ValueError("output_name must end with .mp4")
    safe_path(task, cfg.get("output_dir", "export"), out_name)
    layers = cfg.get("layers")
    if not isinstance(layers, list) or not layers:
        raise ValueError("Expected non-empty layers array")
    for layer in layers:
        if not isinstance(layer, dict) or not isinstance(layer.get("file"), str):
            raise ValueError("Invalid layer entry")
        if not safe_path(layers_dir, layer["file"]).is_file():
            raise ValueError(f"Missing layer file {layer['file']}")
        if not finite(layer.get("z")) or layer["z"] <= 0:
            raise ValueError("Layer z must be positive")
        if "opacity" in layer and (not finite(layer["opacity"]) or not 0 <= layer["opacity"] <= 1):
            raise ValueError("Layer opacity must be in [0, 1]")
        if "blur_sigma" in layer and (not finite(layer["blur_sigma"]) or layer["blur_sigma"] < 0):
            raise ValueError("Layer blur_sigma must be >= 0")
        if "scale" in layer and (not finite(layer["scale"]) or layer["scale"] <= 0):
            raise ValueError("Layer scale must be positive")
    if cfg.get("camera_mode") not in (None, "orbit", "keyframes"):
        raise ValueError("Invalid camera_mode")
    kfs = cfg.get("camera_keyframes")
    if kfs is not None:
        if not isinstance(kfs, list):
            raise ValueError("Expected camera_keyframes array")
        prev = -1.0
        for kf in kfs:
            if (not isinstance(kf, dict) or not finite(kf.get("t")) or not 0 <= kf["t"] <= cfg["duration"]
                    or kf["t"] <= prev
                    or not all(finite(kf.get(k, 0.0)) for k in ("x", "y", "z", "yaw_deg", "pitch_deg", "zoom"))
                    or kf.get("zoom", 1.0) <= 0
                    or kf.get("ease", "smooth") not in ("smooth", "linear", "ease_in", "ease_out")):
                raise ValueError("Invalid camera keyframe")
            prev = kf["t"]
    lights = cfg.get("lights")
    if lights is not None:
        if (not isinstance(lights, dict) or type(lights.get("enabled", False)) is not bool
                or not isinstance(lights.get("pos"), list) or len(lights["pos"]) != 2
                or not all(finite(v) for v in lights["pos"]) or not finite(lights.get("z", 2800))
                or lights.get("z", 2800) <= 0):
            raise ValueError("Invalid lights configuration")
    actor = cfg.get("actor")
    if actor is not None:
        if (not isinstance(actor, dict) or type(actor.get("enabled", False)) is not bool
                or actor.get("performance", "idle") not in ("idle", "sequence", "wave", "wink", "bow", "look", "nod", "shake", "surprise", "welcome")
                or type(actor.get("performance_loop", False)) is not bool
                or not finite(actor.get("performance_start", 0)) or not 0 <= actor.get("performance_start", 0) <= cfg["duration"]
                or not finite(actor.get("z", 820)) or actor.get("z", 820) <= 0
                or not finite(actor.get("scale", 0.85)) or actor.get("scale", 0.85) <= 0
                or not isinstance(actor.get("anchor", [0.5, 0.96]), list)
                or len(actor.get("anchor", [0.5, 0.96])) != 2
                or not all(finite(v) for v in actor.get("anchor", [0.5, 0.96]))):
            raise ValueError("Invalid actor configuration")


def bake_cutscene_video(task, cfg_path, cfg, options):
    if not isinstance(options, dict):
        options = {}
    ogv = bool(options.get("ogv", False))
    snap_b64 = options.get("actor_snapshot_b64")
    if isinstance(snap_b64, str) and snap_b64:
        raw_b64 = snap_b64.split(",", 1)[-1]
        png_bytes = base64.b64decode(raw_b64)
        if len(png_bytes) > 20 * 1024 * 1024:
            raise ValueError("Actor snapshot exceeds 20MB limit")
        snap_path = safe_path(task, cfg.get("output_dir", "export"), "_actor_snapshot.png")
        atomic_bytes(snap_path, png_bytes)
    cmd = [sys.executable, str(ROOT / "core/bake_25d_video.py"), "--config", str(cfg_path)]
    if ogv:
        cmd.append("--ogv")
    result = json.loads(run_pipeline(cmd))
    mp4 = Path(result["mp4"])
    ogv_p = Path(result["ogv"]) if result.get("ogv") else None
    kf = Path(result["keyframes_sheet"])
    url_for = lambda p: "/files/" + quote(task.name) + "/" + quote(p.relative_to(task).as_posix())
    return {
        "ok": True,
        "mp4_url": url_for(mp4),
        "ogv_url": url_for(ogv_p) if ogv_p and ogv_p.is_file() else None,
        "keyframes_url": url_for(kf) if kf.is_file() else None,
        "frames": result["frames"],
        "fps": result["fps"],
        "size": result["size"],
    }


def transcode_cutscene_video(task, cfg, webm_bytes, ogv=False):
    if not webm_bytes or len(webm_bytes) > 128 * 1024 * 1024:
        raise ValueError("Invalid recorded video size")
    out_dir = safe_path(task, cfg.get("output_dir", "export"))
    qa_dir = safe_path(task, cfg.get("qa_dir", "qa"))
    out_dir.mkdir(parents=True, exist_ok=True)
    qa_dir.mkdir(parents=True, exist_ok=True)
    mp4 = safe_path(out_dir, cfg.get("output_name", "parallax_25d_60fps.mp4"))
    sheet = safe_path(qa_dir, "qa_video_keyframes.png")
    fps = cfg["fps"]
    frames = max(1, round(fps * cfg["duration"]))
    ff = shutil.which("ffmpeg") or "ffmpeg"
    with TemporaryDirectory(dir=out_dir) as tmp:
        src = Path(tmp) / "capture.webm"
        src.write_bytes(webm_bytes)
        # MediaRecorder timestamps the warm-up frames before its onstart event.
        # Browser WebMs may have no duration header. Read packet timestamps without decoding.
        probe = run_pipeline([ff, "-loglevel", "error", "-i", str(src), "-map", "0:v:0",
                              "-c:v", "copy", "-progress", "pipe:1", "-f", "null", "-"])
        times = re.findall(r"^out_time_us=(\d+)", probe, flags=re.MULTILINE)
        if not times:
            raise ValueError("No timestamped video frames in recording")
        lead = max(0, int(times[-1]) / 1_000_000 - cfg["duration"])
        filters = (f"trim=start={lead:.6f},setpts=PTS-STARTPTS,scale=trunc(iw/2)*2:trunc(ih/2)*2,"
                   f"fps={fps},tpad=stop_mode=clone:stop={frames}")
        staged = Path(tmp) / "scene.mp4"
        run_pipeline([
            ff, "-y", "-loglevel", "error", "-i", str(src),
            "-vf", filters, "-frames:v", str(frames), "-an",
            "-c:v", "libx264", "-preset", "fast", "-crf", "17",
            "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(staged),
        ])
        run_pipeline([ff, "-y", "-loglevel", "error", "-i", str(staged), "-vf",
                      f"select='not(mod(n,{max(1, frames // 4)}))',scale=480:-2,tile=2x2",
                      "-frames:v", "1", str(Path(tmp) / "sheet.png")])
        staged.replace(mp4)
        (Path(tmp) / "sheet.png").replace(sheet)
        ogv_p = None
        if ogv:
            ogv_p = mp4.with_suffix(".ogv")
            run_pipeline([ff, "-y", "-loglevel", "error", "-i", str(mp4), "-c:v", "libtheora", "-q:v", "9", "-an", str(ogv_p)])
    url_for = lambda p: "/files/" + quote(task.name) + "/" + quote(p.relative_to(task).as_posix())
    return {
        "ok": True,
        "mp4_url": url_for(mp4),
        "ogv_url": url_for(ogv_p) if ogv_p and ogv_p.is_file() else None,
        "keyframes_url": url_for(sheet),
        "frames": frames,
        "fps": cfg["fps"],
        "size": [cfg["width"], cfg["height"]],
    }


class Handler(BaseHTTPRequestHandler):
    def end_headers(self):
        if self.headers.get("Origin") in ORIGINS:
            self.send_header("Access-Control-Allow-Origin", self.headers["Origin"])
            self.send_header("Access-Control-Allow-Methods", "GET, PATCH, PUT, POST, DELETE, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Vary", "Origin")
        super().end_headers()

    def respond(self, data, status=200):
        body = json.dumps(data, ensure_ascii=False, allow_nan=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def serve_file(self, path):
        if not path.is_file():
            raise FileNotFoundError("File not found")
        size = path.stat().st_size
        ctype = mimetypes.guess_type(str(path))[0] or "application/octet-stream"
        rng = self.headers.get("Range")
        if rng and rng.startswith("bytes="):
            start_s, _, end_s = rng[6:].partition("-")
            start = int(start_s) if start_s else 0
            end = int(end_s) if end_s else size - 1
            start = max(0, min(start, size - 1))
            end = max(start, min(end, size - 1))
            length = end - start + 1
            with path.open("rb") as stream:
                stream.seek(start)
                data = stream.read(length)
            self.send_response(206)
            self.send_header("Content-Type", ctype)
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        with path.open("rb") as stream:
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Length", str(size))
            self.end_headers()
            shutil.copyfileobj(stream, self.wfile)

    def body(self):
        length = int(self.headers.get("Content-Length", 0))
        if not 0 < length <= 128*1024*1024:
            raise ValueError("Invalid JSON body length")
        return json.loads(self.rfile.read(length).decode("utf-8-sig"))

    def do_OPTIONS(self):
        self.send_response(204)
        self.end_headers()

    def dispatch(self):
        raw = unquote(self.path.partition("?")[0], errors="strict")
        pieces = raw[1:].split("/") if raw != "/" else []
        if pieces and pieces[-1] == "":
            pieces.pop()
        store = self.server.store
        method = self.command
        if not raw.startswith("/"):
            raise PermissionError("Absolute request target")
        if pieces:
            safe_path(store.root, *pieces)
        if pieces[:1] == ["api"]:
            with self.server.edit_lock:
                if pieces == ["api", "health"] and method == "GET":
                    return self.respond(dict(ok=True, root=str(store.root), version="1.0"))
                if pieces == ["api", "extractors", "status"] and method == "GET":
                    ex = _extractors()
                    cfg = ex.load_settings(store.root)
                    probe = ex.probe_comfyui(cfg["comfyui_url"]) if "probe=1" in self.path else None
                    return self.respond({
                        "settings": ex.mask_settings(cfg),
                        "gemini_models": ex.GEMINI_MODELS,
                        "portrait_presets": {k: len(v) for k, v in ex.PORTRAIT_PRESETS.items()},
                        "comfyui": probe,
                    })
                if pieces == ["api", "extractors", "settings"] and method == "PATCH":
                    ex = _extractors()
                    updated = ex.save_settings(store.root, self.body())
                    return self.respond({"ok": True, "settings": ex.mask_settings(updated)})
                if pieces == ["api", "extractors", "probe-comfyui"] and method == "POST":
                    ex = _extractors()
                    payload = self.body() if int(self.headers.get("Content-Length", 0)) > 0 else {}
                    url = str(payload.get("url") or ex.load_settings(store.root)["comfyui_url"])
                    return self.respond(ex.probe_comfyui(url))
                if pieces[:2] == ["api", "jobs"] and len(pieces) == 3 and method == "GET":
                    jobs = self.server.jobs
                    job = jobs.get(pieces[2]) if jobs is not None else None
                    if job is None:
                        raise FileNotFoundError("Unknown job")
                    data = job.to_dict()
                    if job.status == "completed":
                        try:
                            task = safe_path(store.root, "tasks", job.task_id)
                            data["asset"] = store.asset(job.task_id)
                            data["setup"] = _task_import().get_task_setup(task)
                        except FileNotFoundError:
                            pass
                    return self.respond(data)
                if pieces[:2] == ["api", "jobs"] and len(pieces) == 4 and pieces[3] == "cancel" and method == "POST":
                    jobs = self.server.jobs
                    job = jobs.cancel(pieces[2]) if jobs is not None else None
                    if job is None:
                        raise FileNotFoundError("Unknown job")
                    return self.respond({"ok": True, "job": job.to_dict()})
                if pieces == ["api", "library"] and method == "GET":
                    return self.respond(store.scan())
                if pieces == ["api", "tasks"] and method == "POST":
                    ti = _task_import()
                    payload = self.body()
                    task = ti.create_task(
                        store.root,
                        recipe=str(payload.get("recipe", "")),
                        title=str(payload.get("title", "")),
                        asset_id=str(payload.get("asset_id", "")),
                        master_b64=payload.get("master_b64"),
                        master_filename=str(payload.get("master_filename", "master.png")),
                        psd_b64=payload.get("psd_b64"),
                        layers=payload.get("layers"),
                    )
                    asset = store.asset(task.name)
                    return self.respond({"ok": True, "asset": asset, "setup": ti.get_task_setup(task)}, 201)
                if pieces[:2] == ["api", "library"] and len(pieces) == 3 and method == "PATCH":
                    return self.respond(store.patch(pieces[2], self.body()))
                if pieces[:2] == ["api", "library"] and len(pieces) == 3 and method == "DELETE":
                    _task_import().delete_task(store.root, pieces[2])
                    store.scan()
                    return self.respond({"ok": True, "deleted": pieces[2]})
                if pieces[:2] == ["api", "asset"] and len(pieces) == 5 and pieces[3] == "layers" and method == "DELETE":
                    asset = store.asset(pieces[2])
                    task = safe_path(store.root, "tasks", asset["task_dir"])
                    target = safe_path(task, "layers", pieces[4])
                    if not target.is_file():
                        raise FileNotFoundError("Layer not found")
                    target.unlink()
                    return self.respond({"ok": True, "setup": _task_import().get_task_setup(task)})
                if pieces[:2] == ["api", "asset"] and len(pieces) == 4:
                    if pieces[-1] == "preview-mesh":
                        if method != "POST":
                            return self.respond({"error": "Method not allowed"}, 405)
                        # LibraryStore.asset() can persist its index. Preview must be read-only,
                        # including when this is the first request to a fresh workspace.
                        tasks = safe_path(store.root, "tasks")
                        task = safe_path(tasks, pieces[2])
                        meta = safe_path(task, "task_meta.json")
                        if task.parent != tasks or task.name != pieces[2] or not meta.is_file():
                            raise FileNotFoundError("Unknown asset")
                        if read_json(meta).get("recipe") != "recipe_a":
                            raise ValueError("Mesh rig requires a portrait asset")
                        safe_path(task, "export", "rig.json")
                        return self.respond(build_mesh_rig(task, write=False))
                    asset = store.asset(pieces[2])
                    task = safe_path(store.root, "tasks", asset["task_dir"])
                    action = pieces[-1]
                    if action == "setup" and method == "GET":
                        return self.respond(_task_import().get_task_setup(task))
                    if action == "layers" and method == "POST":
                        ti = _task_import()
                        payload = self.body()
                        setup = ti.upload_task_layers(
                            task,
                            layers=payload.get("layers"),
                            master_b64=payload.get("master_b64"),
                            master_filename=str(payload.get("master_filename", "master.png")),
                            psd_b64=payload.get("psd_b64"),
                            replace=bool(payload.get("replace", False)),
                        )
                        return self.respond({"ok": True, "asset": store.asset(pieces[2]), "setup": setup})
                    if action == "build" and method == "POST":
                        ti = _task_import()
                        payload = self.body() if int(self.headers.get("Content-Length", 0)) > 0 else {}
                        result = ti.build_task(
                            task,
                            blueprint=payload.get("blueprint"),
                            validate_rig=validate_rig,
                            validate_scene_config=validate_scene_config,
                        )
                        return self.respond({**result, "asset": store.asset(pieces[2]), "setup": ti.get_task_setup(task)})
                    if action == "extract" and method == "POST":
                        ex = _extractors()
                        payload = self.body() if int(self.headers.get("Content-Length", 0)) > 0 else {}
                        backend = str(payload.get("backend") or "gemini").strip().lower()
                        if backend not in ("gemini", "comfyui"):
                            raise ValueError(f"Unsupported extraction backend: {backend}")
                        settings = ex.load_settings(store.root)
                        if self.server.jobs is None:
                            self.server.jobs = ex.JobManager()
                        if backend == "gemini":
                            api_key = str(payload.get("api_key") or settings["gemini_api_key"] or "").strip()
                            if not api_key:
                                raise ValueError("Missing Gemini API key. Save a key in AI Auto-Split settings first.")
                            model = str(payload.get("model") or settings["gemini_model"] or ex.DEFAULT_GEMINI_MODEL).strip()
                            preset = str(payload.get("preset") or "starter").strip()
                            layer_count = int(payload.get("layer_count") or 4)
                            only_parts = payload.get("only_parts")
                            if only_parts is not None and not isinstance(only_parts, list):
                                raise ValueError("only_parts must be a list of part IDs")
                            job = self.server.jobs.start(
                                asset["id"],
                                "gemini",
                                lambda j: ex.run_gemini_extraction(
                                    task,
                                    j,
                                    api_key=api_key,
                                    model=model,
                                    preset=preset,
                                    layer_count=layer_count,
                                    only_parts=only_parts,
                                ),
                            )
                        else:
                            comfy_url = str(payload.get("comfyui_url") or settings["comfyui_url"]).strip()
                            workflow = str(payload.get("workflow") or "auto").strip()
                            layer_count = int(payload.get("layers") or payload.get("layer_count") or 4)
                            resolution = int(payload.get("resolution") or 1280)
                            steps = int(payload.get("steps") or 30)
                            seed = int(payload.get("seed") or 42)
                            job = self.server.jobs.start(
                                asset["id"],
                                "comfyui",
                                lambda j: ex.run_comfyui_extraction(
                                    task,
                                    j,
                                    comfyui_url=comfy_url,
                                    workflow=workflow,
                                    layers=layer_count,
                                    resolution=resolution,
                                    steps=steps,
                                    seed=seed,
                                ),
                            )
                        return self.respond({"ok": True, "job": job.to_dict()}, 202)
                    if action == "rig-info" and method == "GET":
                        return self.respond(asset)
                    if action == "run-qa" and method == "POST":
                        return self.respond(run_qa(task, asset["recipe"]))
                    if action in ("scene-config", "bake-video", "transcode-video"):
                        if asset["category"] != "cutscene":
                            raise ValueError("Cutscene endpoint requires a Recipe C asset")
                        cfg_path = safe_path(task, "scene_config.json")
                        if action == "scene-config" and method == "GET":
                            if not cfg_path.is_file():
                                raise FileNotFoundError("Missing scene_config.json")
                            return self.respond(read_json(cfg_path))
                        if action == "scene-config" and method == "PUT":
                            cfg = self.body()
                            validate_scene_config(cfg, task)
                            if cfg_path.is_file():
                                atomic_bytes(safe_path(task, "scene_config.json.bak"), cfg_path.read_bytes())
                            write_json(cfg_path, cfg)
                            return self.respond({"ok": True})
                        if action == "bake-video" and method == "POST":
                            cfg = read_json(cfg_path)
                            validate_scene_config(cfg, task)
                            return self.respond(bake_cutscene_video(task, cfg_path, cfg, self.body()))
                        if action == "transcode-video" and method == "POST":
                            cfg = read_json(cfg_path)
                            validate_scene_config(cfg, task)
                            length = int(self.headers.get("Content-Length", 0))
                            if not 0 < length <= 128 * 1024 * 1024:
                                raise ValueError("Invalid video upload length")
                            ogv = "ogv=1" in self.path
                            return self.respond(transcode_cutscene_video(task, cfg, self.rfile.read(length), ogv=ogv))
                        return self.respond({"error": "Method not allowed"}, 405)
                    if action in ("rig-project", "rebuild-rig-project", "export-godot", "bake-spritesheet"):
                        if asset["category"] != "rig":
                            raise ValueError("Rig project requires a Recipe B asset")
                        path = safe_path(task, "export", "rig_project.json")
                        spec = safe_path(task, "export", "skeleton_spec.json")
                        if action == "rebuild-rig-project" and method == "POST":
                            return self.respond(build_rig_project(task))
                        if action == "rig-project" and method == "PUT":
                            project = self.body()
                            validate_rig_project(project)
                            if project["asset_id"] != read_json(spec)["asset_id"]:
                                raise ValueError("asset_id must match the skeleton spec")
                            if path.is_file():
                                atomic_bytes(safe_path(task, "export", "rig_project.json.bak"), path.read_bytes())
                            write_json(path, project)
                            return self.respond({"ok": True})
                        if (action, method) not in (("rig-project", "GET"), ("export-godot", "POST"),
                                                     ("bake-spritesheet", "POST")):
                            return self.respond({"error": "Method not allowed"}, 405)
                        project = read_json(path) if path.is_file() else build_rig_project(task)
                        validate_rig_project(project)
                        if action == "rig-project":
                            return self.respond(project)
                        runtime = safe_path(store.root, "godot_runtime")
                        if action == "export-godot":
                            return self.respond(export_godot(runtime, path, project))
                        return self.respond(bake_spritesheet(runtime, task, path, project, self.body()))
                    if asset["category"] != "portrait":
                        raise ValueError("Mesh rig requires a portrait asset")
                    export = safe_path(task, "export")
                    safe_path(export, "rig.json")
                    mesh = safe_path(export, "mesh_rig.json")
                    if action == "mesh-rig" and method == "GET":
                        return self.respond(read_json(mesh) if mesh.is_file() else build_mesh_rig(task))
                    if (action, method) in (("mesh-rig", "PUT"), ("rebuild-mesh", "POST")):
                        if action == "rebuild-mesh":
                            rig = build_mesh_rig(task, write=False)
                        else:
                            rig = self.body()
                            validate_rig(rig)
                        if mesh.is_file():
                            atomic_bytes(safe_path(export, "mesh_rig.json.bak"), mesh.read_bytes())
                        write_json(mesh, rig)
                        return self.respond(rig if action == "rebuild-mesh" else {"ok": True})
            raise FileNotFoundError("Unknown API endpoint")
        if method != "GET":
            return self.respond({"error": "Method not allowed"}, 405)
        if pieces[:1] == ["files"]:
            if len(pieces) < 3:
                raise FileNotFoundError("Missing task file")
            task = safe_path(store.root / "tasks", pieces[1])
            if not (task / "task_meta.json").is_file():
                raise FileNotFoundError("Unknown task")
            return self.serve_file(safe_path(task, *pieces[2:]))
        dist = safe_path(store.root, "workbench", "web", "dist")
        file = safe_path(dist, *pieces)
        return self.serve_file(file if file.is_file() else safe_path(dist, "index.html"))

    def handle_method(self):
        try:
            self.dispatch()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass
        except PermissionError as exc:
            self.respond({"error": str(exc)}, 403)
        except FileNotFoundError as exc:
            self.respond({"error": str(exc)}, 404)
        except (ValueError, KeyError, TypeError, OverflowError) as exc:
            self.respond({"error": str(exc)}, 400)
        except OSError as exc:
            self.respond({"error": str(exc)}, 500)

    do_GET = do_PATCH = do_PUT = do_POST = do_DELETE = handle_method


class WorkbenchServer(ThreadingHTTPServer):
    # On Windows, address reuse lets two workspaces bind the same live port.
    allow_reuse_address = os.name != "nt"

    def server_bind(self):
        if os.name == "nt":
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


def create_server(host="127.0.0.1", port=8790, root_dir=ROOT):
    server = WorkbenchServer((host, port), Handler)
    server.store = LibraryStore(root_dir)
    server.edit_lock = RLock()
    server.jobs = None
    return server


def check_frontend():
    dist = ROOT / "workbench/web/dist"
    index = dist / "index.html"
    page = index.read_text(encoding="utf-8") if index.is_file() else ""
    assets = re.findall(r'(?:src|href)="/(assets/[^"]+)"', page)
    if not assets or any(not (dist / name).is_file() for name in assets):
        raise FileNotFoundError("Missing web interface. Extract the complete release ZIP "
                                "or run npm --prefix workbench/web run build.")


def launch_server(host, port):
    try:
        return create_server(host, port)
    except OSError as exc:
        # Bind a fresh listener instead of sending the browser to another workspace.
        if not port or exc.errno not in (errno.EADDRINUSE, errno.EACCES):
            raise
        print(f"Port {port} is unavailable. Selecting a free port.", flush=True)
        return create_server(host, 0)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8790)
    parser.add_argument("--launch", action="store_true", help="Open the browser and allow a free port")
    parser.add_argument("--check", action="store_true", help="Check the installed web interface and exit")
    args = parser.parse_args()
    if args.launch or args.check:
        try:
            check_frontend()
        except OSError as exc:
            parser.exit(1, f"ERROR: {exc}\n")
    if args.check:
        print("OK: Python and web interface are ready.")
        sys.exit(0)
    make_server = launch_server if args.launch else create_server
    with make_server(args.host, args.port) as server:
        url = f"http://{args.host}:{server.server_port}"
        print(f"Workbench listening on {url}", flush=True)
        if args.launch and os.getenv("L2D_NO_BROWSER") != "1":
            import webbrowser
            try:
                if not webbrowser.open(url):
                    print("Open the address above in your browser.", flush=True)
            except (OSError, webbrowser.Error):
                print("Open the address above in your browser.", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
