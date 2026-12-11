#!/usr/bin/env python3
"""JSON-driven 60fps true-3D-perspective 2.5D parallax MP4/OGV renderer + 4-keyframe QA sheet.
Supports orbit & keyframe camera modes, per-layer depth/opacity/offset/scale/blur,
dynamic 3D star light (god-rays, solar flare, rim light, console bounce), live actor snapshot,
and particle FX (starlight_dust, canyon_dust, embers, fairy_motes, stars).
"""

from __future__ import annotations

import argparse
import json
import math
import shutil
import subprocess
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw


def ffmpeg_bin() -> str:
    found = shutil.which("ffmpeg")
    if found:
        return found
    return "ffmpeg"


def hex_to_rgb01(hex_str: str, default: tuple[float, float, float]) -> tuple[float, float, float]:
    if not isinstance(hex_str, str):
        return default
    s = hex_str.strip().lstrip("#")
    if len(s) == 6:
        try:
            return (int(s[0:2], 16) / 255.0, int(s[2:4], 16) / 255.0, int(s[4:6], 16) / 255.0)
        except ValueError:
            return default
    return default


def ease_at(ease: str, u: float) -> float:
    u = max(0.0, min(1.0, u))
    if ease == "linear":
        return u
    if ease == "ease_in":
        return u * u
    if ease == "ease_out":
        return 1.0 - (1.0 - u) * (1.0 - u)
    return u * u * (3.0 - 2.0 * u)


def rotation_matrix_xy(yaw_rad: float, pitch_rad: float) -> np.ndarray:
    cy, sy = math.cos(yaw_rad), math.sin(yaw_rad)
    cp, sp = math.cos(pitch_rad), math.sin(pitch_rad)
    Ry = np.array([[cy, 0.0, sy], [0.0, 1.0, 0.0], [-sy, 0.0, cy]], dtype=np.float64)
    Rx = np.array([[1.0, 0.0, 0.0], [0.0, cp, -sp], [0.0, sp, cp]], dtype=np.float64)
    return Rx @ Ry


def evaluate_camera(cfg: dict, t: float, duration: float) -> tuple[float, float, float, float, float, float]:
    """Return (cam_x, cam_y, cam_z, yaw_rad, pitch_rad, zoom_mul)."""
    mode = cfg.get("camera_mode", "orbit")
    kfs = cfg.get("camera_keyframes")
    if mode == "keyframes" and isinstance(kfs, list) and kfs:
        if t <= float(kfs[0]["t"]):
            k = kfs[0]
            return (float(k.get("x", 0.0)), float(k.get("y", 0.0)), float(k.get("z", 0.0)),
                    math.radians(float(k.get("yaw_deg", 0.0))), math.radians(float(k.get("pitch_deg", 0.0))),
                    float(k.get("zoom", 1.0)))
        for i in range(1, len(kfs)):
            if t < float(kfs[i]["t"]):
                a, b = kfs[i - 1], kfs[i]
                ta, tb = float(a["t"]), float(b["t"])
                u = ease_at(str(a.get("ease", "smooth")), (t - ta) / max(1e-6, tb - ta))
                mix = lambda key, default=0.0: float(a.get(key, default)) + (float(b.get(key, default)) - float(a.get(key, default))) * u
                return (mix("x"), mix("y"), mix("z"),
                        math.radians(mix("yaw_deg")), math.radians(mix("pitch_deg")), mix("zoom", 1.0))
        k = kfs[-1]
        return (float(k.get("x", 0.0)), float(k.get("y", 0.0)), float(k.get("z", 0.0)),
                math.radians(float(k.get("yaw_deg", 0.0))), math.radians(float(k.get("pitch_deg", 0.0))),
                float(k.get("zoom", 1.0)))

    cam_cfg = cfg.get("camera", {})
    amp_x = float(cam_cfg.get("amp_x", 42.0))
    amp_y = float(cam_cfg.get("amp_y", 12.0))
    dolly_z = float(cam_cfg.get("dolly_z", 85.0))
    yaw_deg = float(cam_cfg.get("yaw_deg", -1.4))
    pitch_deg = float(cam_cfg.get("pitch_deg", 0.45))
    theta = math.tau * (t / max(1e-6, duration))
    return (
        amp_x * math.sin(theta),
        amp_y * math.sin(2.0 * theta),
        dolly_z * (0.5 - 0.5 * math.cos(theta)),
        math.radians(yaw_deg * math.sin(theta)),
        math.radians(pitch_deg * math.sin(2.0 * theta)),
        1.0,
    )


def project_point_3d(
    norm_xy: tuple[float, float],
    z_plane: float,
    w: int,
    h: int,
    f: float,
    cam_pos: tuple[float, float, float],
    yaw_rad: float,
    pitch_rad: float,
    base_zoom: float,
) -> tuple[float, float]:
    cx, cy = w * 0.5, h * 0.5
    s = z_plane / f
    pt = np.array([(norm_xy[0] * w - cx) * s, (norm_xy[1] * h - cy) * s, z_plane], dtype=np.float64)
    R = rotation_matrix_xy(yaw_rad, pitch_rad)
    Xc, Yc, Zc = (pt - np.array(cam_pos, dtype=np.float64)) @ R
    f_eff = f * base_zoom
    return (float(cx + f_eff * (Xc / max(Zc, 10.0))), float(cy + f_eff * (Yc / max(Zc, 10.0))))


def compute_plane_homography(
    w: int,
    h: int,
    f: float,
    z_plane: float,
    cam_pos: tuple[float, float, float],
    yaw_rad: float,
    pitch_rad: float,
    base_zoom: float,
    extra_offset: tuple[float, float] = (0.0, 0.0),
    extra_rot_deg: float = 0.0,
    rot_pivot: tuple[float, float] | None = None,
    extra_scale: float = 1.0,
) -> np.ndarray:
    cx, cy = w * 0.5, h * 0.5
    px, py = rot_pivot if rot_pivot is not None else (cx, cy)
    src_pts = np.array([[0, 0], [w, 0], [w, h], [0, h]], dtype=np.float32)

    ox, oy = extra_offset
    ang = math.radians(extra_rot_deg)
    ca, sa = math.cos(ang), math.sin(ang)

    s = z_plane / f
    world_pts = []
    for u, v in src_pts:
        du, dv = (u - px) * extra_scale, (v - py) * extra_scale
        ru = px + (du * ca - dv * sa) + ox
        rv = py + (du * sa + dv * ca) + oy
        world_pts.append([(ru - cx) * s, (rv - cy) * s, z_plane])
    world_pts = np.array(world_pts, dtype=np.float64)

    R = rotation_matrix_xy(yaw_rad, pitch_rad)
    p_cam = (world_pts - np.array(cam_pos, dtype=np.float64)) @ R

    f_eff = f * base_zoom
    dst_pts = [
        [cx + f_eff * (Xc / max(Zc, 10.0)), cy + f_eff * (Yc / max(Zc, 10.0))]
        for Xc, Yc, Zc in p_cam
    ]
    return cv2.getPerspectiveTransform(src_pts, np.array(dst_pts, dtype=np.float32))


def alpha_blend_over(dst_rgb: np.ndarray, src_rgba: np.ndarray, alpha_mul: float = 1.0) -> None:
    a = np.clip(src_rgba[..., 3:4] * alpha_mul, 0.0, 1.0)
    dst_rgb[:] = src_rgba[..., :3] * a + dst_rgb * (1.0 - a)


def apply_actor_lighting(
    actor_rgba: np.ndarray,
    light_xy: tuple[float, float],
    actor_xy: tuple[float, float],
    lights: dict,
    actor_cfg: dict,
) -> np.ndarray:
    """Apply directional warm star rim-light, cyan console bounce, and bridge ambient tint onto RGBA actor."""
    out = actor_rgba.copy()
    alpha = out[..., 3]
    if float(alpha.max()) < 0.02:
        return out
    h, w = alpha.shape

    # Ambient cool tint
    amb_str = float(actor_cfg.get("ambient_strength", 0.16))
    if amb_str > 0.001:
        amb_col = np.array(hex_to_rgb01(actor_cfg.get("ambient_tint", "#0d1b32"), (0.05, 0.11, 0.20)), dtype=np.float32)
        out[..., :3] = out[..., :3] * (1.0 - amb_str) + amb_col * amb_str

    if not lights.get("enabled", False):
        return out

    # Direction from actor toward star light
    dx = light_xy[0] - actor_xy[0]
    dy = light_xy[1] - actor_xy[1]
    dist = max(1.0, math.hypot(dx, dy))
    nx, ny = dx / dist, dy / dist

    rim_str = float(actor_cfg.get("rim_light", 0.72)) * float(lights.get("intensity", 0.85))
    if rim_str > 0.01:
        # Rim mask = alpha minus shifted alpha away from light
        shift_x = int(round(-nx * max(4.0, w * 0.006)))
        shift_y = int(round(-ny * max(4.0, w * 0.006)))
        M = np.float32([[1, 0, shift_x], [0, 1, shift_y]])
        shifted = cv2.warpAffine(alpha, M, (w, h), borderMode=cv2.BORDER_CONSTANT, borderValue=0.0)
        rim = np.clip(alpha - shifted, 0.0, 1.0)
        rim = cv2.GaussianBlur(rim, (0, 0), sigmaX=3.2) * alpha
        star_col = np.array(hex_to_rgb01(lights.get("color", "#ffb85c"), (1.0, 0.72, 0.36)), dtype=np.float32)
        out[..., :3] = np.clip(out[..., :3] + rim[..., None] * star_col * (rim_str * 1.15), 0.0, 1.0)

    c_glow = float(actor_cfg.get("console_glow", 0.35)) * float(lights.get("console_intensity", 0.40))
    if c_glow > 0.01:
        M_low = np.float32([[1, 0, int(round(nx * 5.0))], [0, 1, -6.0]])
        shifted_l = cv2.warpAffine(alpha, M_low, (w, h), borderMode=cv2.BORDER_CONSTANT, borderValue=0.0)
        c_rim = cv2.GaussianBlur(np.clip(alpha - shifted_l, 0.0, 1.0), (0, 0), sigmaX=5.0) * alpha
        c_col = np.array(hex_to_rgb01(lights.get("console_color", "#28d7ff"), (0.16, 0.84, 1.0)), dtype=np.float32)
        out[..., :3] = np.clip(out[..., :3] + c_rim[..., None] * c_col * (c_glow * 0.85), 0.0, 1.0)

    return out


def render_star_light_pass(
    canvas: np.ndarray,
    light_xy: tuple[float, float],
    lights: dict,
    t: float,
    mode: str,
) -> np.ndarray:
    """mode='rays' renders volumetric shafts; mode='flare' renders core bloom + anamorphic streak."""
    if not lights.get("enabled", False):
        return canvas
    h, w, _ = canvas.shape
    lx, ly = light_xy
    intensity = float(lights.get("intensity", 0.85))
    pulse = 1.0 + 0.07 * math.sin(t * float(lights.get("pulse_speed", 0.65)) * math.tau)
    eff = intensity * pulse
    col = np.array(hex_to_rgb01(lights.get("color", "#ffb85c"), (1.0, 0.72, 0.36)), dtype=np.float32)

    # Render lighting buffer at quarter resolution for fast silky smooth gradients
    qw, qh = max(64, w // 4), max(36, h // 4)
    qlx, qly = lx / 4.0, ly / 4.0
    yy, xx = np.mgrid[0:qh, 0:qw].astype(np.float32)
    dx = xx - qlx
    dy = yy - qly
    r = np.hypot(dx, dy) + 1e-4
    buf = np.zeros((qh, qw, 3), dtype=np.float32)

    if mode == "rays":
        rays_str = float(lights.get("rays", 0.62)) * eff
        if rays_str > 0.01:
            ang = np.arctan2(dy, dx)
            shafts = (
                0.45 * np.maximum(0.0, np.sin(ang * 5.0 + 0.4 + t * 0.12)) ** 3
                + 0.35 * np.maximum(0.0, np.sin(ang * 9.0 - 1.1 - t * 0.08)) ** 4
                + 0.25 * np.maximum(0.0, np.cos(ang * 3.0 + 0.9)) ** 2
            )
            falloff = np.exp(-r / (qw * 0.42))
            buf += (shafts * falloff * rays_str * 0.42)[..., None] * col
        c_int = float(lights.get("console_intensity", 0.40))
        if c_int > 0.01:
            c_col = np.array(hex_to_rgb01(lights.get("console_color", "#28d7ff"), (0.16, 0.84, 1.0)), dtype=np.float32)
            cr = np.hypot((xx - qw * 0.5) * 0.7, (yy - qh * 0.58) * 1.4)
            buf += (np.exp(-cr / (qw * 0.16)) * c_int * 0.24)[..., None] * c_col
    elif mode == "flare":
        flare_str = float(lights.get("flare", 0.55)) * eff
        if flare_str > 0.01:
            core = np.exp(-r / (qw * 0.055)) * 0.55 + np.exp(-r / (qw * 0.22)) * 0.22
            # Subtle horizontal sci-fi anamorphic streak
            streak = np.exp(-np.abs(dy) / 2.2) * np.exp(-np.abs(dx) / (qw * 0.28)) * 0.34
            buf += ((core + streak) * flare_str)[..., None] * (col * 0.7 + 0.3)

    if float(buf.max()) > 1e-4:
        up = cv2.resize(buf, (w, h), interpolation=cv2.INTER_LINEAR)
        return np.clip(canvas + up, 0.0, 1.0)
    return canvas


def create_vignette(w: int, h: int, strength: float) -> np.ndarray:
    if strength <= 0.0:
        return np.ones((h, w, 1), dtype=np.float32)
    y = np.linspace(-1.0, 1.0, h, dtype=np.float32)[:, None]
    x = np.linspace(-1.0, 1.0, w, dtype=np.float32)[None, :]
    r2 = x * x * 0.85 + y * y
    vig = 1.0 - strength * np.clip((r2 - 0.38) / 1.12, 0.0, 1.0) ** 1.5
    return vig[..., None]


def init_particles(fx_type: str, w: int, h: int, count: int, seed: int) -> list[dict]:
    rng = np.random.default_rng(seed)
    items = []
    if fx_type == "canyon_dust":
        for _ in range(count):
            depth = rng.uniform(0.45, 1.65)
            items.append({
                "x0": rng.uniform(0.0, 1.0) * w,
                "y0": rng.uniform(0.08, 0.96) * h,
                "depth": depth,
                "vx": rng.uniform(28.0, 72.0) * depth,
                "vy": rng.uniform(-14.0, 10.0) * depth,
                "sway_amp": rng.uniform(6.0, 18.0),
                "sway_phase": rng.uniform(0.0, math.tau),
                "radius": rng.uniform(1.4, 4.2) * (0.7 + 0.3 * depth),
                "bright": rng.uniform(0.28, 0.78),
                "tw_phase": rng.uniform(0.0, math.tau),
                "tw_freq": int(rng.choice([1, 2])),
                "warm": bool(rng.random() > 0.25),
            })
    elif fx_type == "starlight_dust":
        for _ in range(count):
            depth = rng.uniform(0.35, 1.75)
            items.append({
                "x0": rng.uniform(0.0, 1.0) * w,
                "y0": rng.uniform(0.05, 0.95) * h,
                "depth": depth,
                "vx": rng.uniform(-18.0, 14.0) * depth,
                "vy": rng.uniform(-22.0, -5.0) * depth,
                "sway_amp": rng.uniform(8.0, 22.0),
                "sway_phase": rng.uniform(0.0, math.tau),
                "radius": rng.uniform(1.2, 3.6) * (0.65 + 0.35 * depth),
                "bright": rng.uniform(0.32, 0.88),
                "tw_phase": rng.uniform(0.0, math.tau),
                "tw_freq": int(rng.choice([1, 2, 3])),
                "warm": bool(rng.random() > 0.42),
            })
    elif fx_type in ("embers", "fairy_motes", "stars"):
        for _ in range(count):
            items.append({
                "x0": rng.uniform(0.05, 0.95) * w,
                "y0": rng.uniform(0.04, 0.94) * h,
                "depth": rng.uniform(0.45, 1.55),
                "vx": 0.0,
                "vy": 0.0 if fx_type == "stars" else -rng.choice([1, 2]) * h * 0.09,
                "sway_amp": rng.uniform(10.0, 28.0),
                "sway_phase": rng.uniform(0.0, math.tau),
                "radius": rng.uniform(1.8, 4.5),
                "bright": rng.uniform(0.42, 0.92),
                "tw_phase": rng.uniform(0.0, math.tau),
                "tw_freq": int(rng.choice([1, 2, 3])),
                "warm": bool(rng.random() > 0.4),
            })
    return items


def apply_fx(
    frame: np.ndarray,
    fx_cfg: dict,
    particles: list[dict],
    t: float,
    theta: float,
    cam_x: float,
    cam_y: float,
) -> np.ndarray:
    fx_type = str(fx_cfg.get("type", "none"))
    if fx_type == "none" or not particles:
        return frame
    h, w, _ = frame.shape
    wind_x = float(fx_cfg.get("wind_x", 1.0))
    wind_y = float(fx_cfg.get("wind_y", 1.0))
    bright_mul = float(fx_cfg.get("brightness", 1.0))
    layer = np.zeros((h, w, 3), dtype=np.float32)

    for p in particles:
        px = (p["x0"] + p["vx"] * wind_x * t + math.sin(theta + p["sway_phase"]) * p["sway_amp"] - cam_x * p["depth"] * 1.1) % w
        py = (p["y0"] + p["vy"] * wind_y * t + math.cos(theta + p["sway_phase"]) * (p["sway_amp"] * 0.45) - cam_y * p["depth"] * 1.1) % h
        tw = 0.55 + 0.45 * math.sin(p["tw_freq"] * theta + p["tw_phase"])
        val = p["bright"] * tw * bright_mul
        if fx_type == "canyon_dust":
            col = (val * 1.0, val * 0.78, val * 0.46) if p["warm"] else (val * 0.85, val * 0.74, val * 0.65)
        elif fx_type == "starlight_dust":
            col = (val * 1.0, val * 0.80, val * 0.45) if p["warm"] else (val * 0.40, val * 0.88, val * 1.0)
        elif fx_type == "embers":
            col = (val * 1.0, val * 0.58, val * 0.22) if p["warm"] else (val * 1.0, val * 0.84, val * 0.48)
        else:
            col = (val * 0.96, val * 0.92, val * 0.80) if p["warm"] else (val * 0.72, val * 0.88, val * 1.0)
        ix, iy = int(px), int(py)
        r = max(1, int(round(p["radius"])))
        cv2.circle(layer, (ix, iy), r, col, -1, lineType=cv2.LINE_AA)

    glow = cv2.GaussianBlur(layer, (0, 0), sigmaX=2.2)
    return np.clip(frame + layer * 0.55 + glow * 0.85, 0.0, 1.0)


def load_actor_canvas(base_dir: Path, cfg: dict, W: int, H: int) -> np.ndarray | None:
    actor = cfg.get("actor")
    if not isinstance(actor, dict) or not actor.get("enabled"):
        return None
    # Prefer live snapshot saved by workbench, fallback to actor task washed_master.png
    candidates = [base_dir / cfg.get("output_dir", "export") / "_actor_snapshot.png"]
    aid = actor.get("asset_id")
    if isinstance(aid, str) and aid:
        candidates.append(base_dir.parent / aid / "washed_master.png")
    src_path = next((p for p in candidates if p.is_file()), None)
    if src_path is None:
        return None
    im = Image.open(src_path).convert("RGBA")
    target_h = max(32, int(round(H * float(actor.get("scale", 0.86)))))
    target_w = max(32, int(round(target_h * im.width / max(1, im.height))))
    im = im.resize((target_w, target_h), Image.LANCZOS)
    canvas = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    ax, ay = actor.get("anchor", [0.5, 0.96])
    px = int(round(float(ax) * W - target_w * 0.5))
    py = int(round(float(ay) * H - target_h))
    canvas.alpha_composite(im, (px, py))
    return np.asarray(canvas, dtype=np.float32) / 255.0


def main() -> None:
    parser = argparse.ArgumentParser(description="Render 60fps 2.5D parallax MP4 (and optional OGV) from scene_config.json.")
    parser.add_argument("--config", required=True, help="Path to scene_config.json")
    parser.add_argument("--ogv", action="store_true", help="Also encode Ogg Theora .ogv for Godot VideoStreamTheora")
    args = parser.parse_args()

    cfg_path = Path(args.config).expanduser().resolve()
    cfg = json.loads(cfg_path.read_text(encoding="utf-8-sig"))
    base_dir = cfg_path.parent
    layers_dir = base_dir / cfg.get("layers_dir", "layers")
    out_dir = base_dir / cfg.get("output_dir", "export")
    qa_dir = base_dir / cfg.get("qa_dir", "qa")
    out_dir.mkdir(parents=True, exist_ok=True)
    qa_dir.mkdir(parents=True, exist_ok=True)

    W = int(cfg.get("width", 1920))
    H = int(cfg.get("height", 1080))
    fps = int(cfg.get("fps", 60))
    duration = float(cfg.get("duration", 8.0))
    focal = float(cfg.get("focal_length", 1450.0))
    base_zoom = float(cfg.get("base_zoom", 1.12))
    vignette_strength = float(cfg.get("vignette", 0.14))

    fx_cfg = cfg.get("fx", {})
    fx_type = str(fx_cfg.get("type", "none"))
    fx_count = int(fx_cfg.get("count", 48))
    fx_seed = int(fx_cfg.get("seed", 42))
    lights = cfg.get("lights") if isinstance(cfg.get("lights"), dict) else {}
    actor_cfg = cfg.get("actor") if isinstance(cfg.get("actor"), dict) else {}

    render_items: list[dict] = []
    for item in cfg["layers"]:
        if item.get("visible", True) is False:
            continue
        fpath = layers_dir / item["file"]
        im = Image.open(fpath).convert("RGBA").resize((W, H), Image.LANCZOS)
        arr = np.asarray(im, dtype=np.float32) / 255.0
        blur_sigma = float(item.get("blur_sigma", 0.0))
        if blur_sigma > 0.0:
            arr[..., :3] = cv2.GaussianBlur(arr[..., :3], (0, 0), sigmaX=blur_sigma)
        render_items.append({"kind": "layer", "z": float(item["z"]), "item": item, "arr": arr})

    actor_arr = load_actor_canvas(base_dir, cfg, W, H)
    if actor_arr is not None:
        render_items.append({"kind": "actor", "z": float(actor_cfg.get("z", 820.0)), "item": actor_cfg, "arr": actor_arr})

    # Painter's order: farthest z first
    render_items.sort(key=lambda r: -r["z"])

    vig = create_vignette(W, H, vignette_strength)
    particles = init_particles(fx_type, W, H, fx_count, fx_seed)

    total_frames = max(1, int(round(fps * duration)))
    mp4_path = out_dir / cfg.get("output_name", "parallax_25d_60fps.mp4")

    ff = ffmpeg_bin()
    ffmpeg_cmd = [
        ff, "-y", "-loglevel", "error",
        "-f", "rawvideo", "-vcodec", "rawvideo", "-pix_fmt", "rgb24",
        "-s", f"{W}x{H}", "-r", str(fps), "-i", "-",
        "-c:v", "libx264", "-preset", "medium", "-crf", "17",
        "-pix_fmt", "yuv420p", "-movflags", "+faststart",
        str(mp4_path),
    ]
    proc = subprocess.Popen(ffmpeg_cmd, stdin=subprocess.PIPE, stderr=subprocess.PIPE)
    assert proc.stdin is not None

    key_times = [0.0, duration * 0.25, duration * 0.5, duration * 0.75]
    key_indices = {min(total_frames - 1, int(round(kt * fps))): kt for kt in key_times}
    captured_keys: list[tuple[float, Image.Image]] = []

    for fi in range(total_frames):
        t = fi / fps
        theta = math.tau * (t / max(1e-6, duration))
        cam_x, cam_y, cam_z, yaw, pitch, zoom_mul = evaluate_camera(cfg, t, duration)
        eff_zoom = base_zoom * zoom_mul
        light_xy = project_point_3d(
            tuple(lights.get("pos", [0.69, 0.33])),
            float(lights.get("z", 2800.0)),
            W, H, focal, (cam_x, cam_y, cam_z), yaw, pitch, eff_zoom,
        )

        canvas = np.zeros((H, W, 3), dtype=np.float32)
        rays_done = False
        for entry in render_items:
            if not rays_done and lights.get("enabled") and entry["z"] <= float(actor_cfg.get("z", 900.0)) + 50.0:
                canvas = render_star_light_pass(canvas, light_xy, lights, t, "rays")
                rays_done = True

            item = entry["item"]
            if entry["kind"] == "actor":
                H_mat = compute_plane_homography(
                    W, H, focal, entry["z"],
                    (cam_x, cam_y, cam_z), yaw, pitch, eff_zoom,
                )
                warped = cv2.warpPerspective(
                    entry["arr"], H_mat, (W, H),
                    flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=(0.0, 0.0, 0.0, 0.0),
                )
                ax, ay = item.get("anchor", [0.5, 0.96])
                actor_xy = project_point_3d((float(ax), float(ay) - float(item.get("scale", 0.86)) * 0.5),
                                            entry["z"], W, H, focal, (cam_x, cam_y, cam_z), yaw, pitch, eff_zoom)
                lit = apply_actor_lighting(warped, light_xy, actor_xy, lights, item)
                alpha_blend_over(canvas, lit, alpha_mul=1.0)
            else:
                mot = item.get("motion", {})
                ox = float(item.get("offset_x", 0.0)) + float(mot.get("bob_x", 0.0)) * math.sin(float(mot.get("bob_x_freq", 1.0)) * theta)
                oy = float(item.get("offset_y", 0.0)) + float(mot.get("bob_y", 0.0)) * math.sin(float(mot.get("bob_y_freq", 1.0)) * theta)
                rot_deg = float(mot.get("rot_deg", 0.0)) * math.sin(float(mot.get("rot_freq", 1.0)) * theta)
                piv_norm = mot.get("rot_pivot", [0.5, 0.5])
                piv = (float(piv_norm[0]) * W, float(piv_norm[1]) * H)
                alpha_mul = float(item.get("opacity", 1.0)) * (1.0 + float(mot.get("alpha_pulse", 0.0)) * math.sin(float(mot.get("alpha_freq", 1.0)) * theta))
                H_mat = compute_plane_homography(
                    W, H, focal, entry["z"],
                    (cam_x, cam_y, cam_z), yaw, pitch, eff_zoom,
                    extra_offset=(ox, oy), extra_rot_deg=rot_deg, rot_pivot=piv,
                    extra_scale=float(item.get("scale", 1.0)),
                )
                warped = cv2.warpPerspective(
                    entry["arr"], H_mat, (W, H),
                    flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=(0.0, 0.0, 0.0, 0.0),
                )
                alpha_blend_over(canvas, warped, alpha_mul=alpha_mul)

        if not rays_done and lights.get("enabled"):
            canvas = render_star_light_pass(canvas, light_xy, lights, t, "rays")
        if lights.get("enabled"):
            canvas = render_star_light_pass(canvas, light_xy, lights, t, "flare")

        canvas = apply_fx(canvas, fx_cfg, particles, t, theta, cam_x, cam_y)
        canvas = np.clip(canvas * vig, 0.0, 1.0)
        rgb8 = (canvas * 255.0 + 0.5).astype(np.uint8)
        proc.stdin.write(rgb8.tobytes())

        if fi in key_indices:
            captured_keys.append((key_indices[fi], Image.fromarray(rgb8, mode="RGB")))

    proc.stdin.close()
    stderr_out = proc.stderr.read().decode("utf-8", errors="ignore") if proc.stderr else ""
    ret = proc.wait()
    if ret != 0:
        raise RuntimeError(f"FFmpeg failed ({ret}): {stderr_out[-800:]}")

    # Build 2x2 visual keyframe sheet
    kw, kh = 640, int(round(640 * H / W))
    pad, hdr = 14, 34
    ksheet = Image.new("RGB", (pad * 3 + kw * 2, pad * 3 + hdr * 2 + kh * 2), (12, 15, 24))
    draw = ImageDraw.Draw(ksheet)
    for idx, (kt, kim) in enumerate(captured_keys[:4]):
        col, row = idx % 2, idx // 2
        x = pad + col * (kw + pad)
        y = pad + row * (kh + hdr + pad)
        ksheet.paste(kim.resize((kw, kh), Image.LANCZOS), (x, y + hdr))
        draw.rectangle([x - 1, y + hdr - 1, x + kw, y + hdr + kh], outline=(80, 100, 136), width=1)
        draw.text((x + 4, y + 8), f"t = {kt:.2f}s", fill=(235, 242, 255))
    key_sheet_path = qa_dir / "qa_video_keyframes.png"
    ksheet.save(key_sheet_path, format="PNG")

    ogv_path = None
    if args.ogv:
        ogv_path = mp4_path.with_suffix(".ogv")
        subprocess.run(
            [ff, "-y", "-i", str(mp4_path), "-c:v", "libtheora", "-q:v", "9", "-an", str(ogv_path)],
            check=True, capture_output=True,
        )

    print(json.dumps({
        "ok": True,
        "mp4": str(mp4_path),
        "ogv": str(ogv_path) if ogv_path else None,
        "keyframes_sheet": str(key_sheet_path),
        "frames": total_frames,
        "fps": fps,
        "size": [W, H],
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
