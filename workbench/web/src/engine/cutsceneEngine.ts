import type { CameraKeyframe, CutsceneConfig } from "./cutsceneTypes";

export type Point = [number, number];
export type CameraPose = Omit<CameraKeyframe, "ease" | "t">;
export const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));
const neutral: CameraPose = { x: 0, y: 0, z: 0, yaw_deg: 0, pitch_deg: 0, zoom: 1 };
const SNAP = .02;
export const CAMERA_PRESETS = {
  "电影缓推": { amp_x: 14, amp_y: 2, dolly_z: 76, yaw_deg: -.35, pitch_deg: .08 },
  "静谧巡视": { amp_x: 28, amp_y: 3, dolly_z: 24, yaw_deg: -.55, pitch_deg: .1 },
  "史诗环绕": { amp_x: 48, amp_y: 7, dolly_z: 90, yaw_deg: -1.3, pitch_deg: .24 },
};

export function evaluateCamera(cfg: CutsceneConfig, t: number, mouseOffset: Point = [0, 0]): CameraPose {
  const frames = cfg.camera_keyframes;
  const pose = { ...neutral };
  if (cfg.camera_mode === "keyframes" && frames?.length) {
    const i = frames.findIndex(f => f.t >= t);
    const b = frames[i < 0 ? frames.length - 1 : i];
    const a = frames[i > 0 ? i - 1 : i < 0 ? frames.length - 1 : 0];
    const u = a === b ? 0 : clamp((t - a.t) / (b.t - a.t), 0, 1);
    const k = a.ease === "smooth" ? u * u * (3 - 2 * u) : a.ease === "ease_in" ? u * u :
      a.ease === "ease_out" ? u * (2 - u) : u;
    for (const key of Object.keys(pose) as (keyof CameraPose)[]) pose[key] = a[key] + (b[key] - a[key]) * k;
  } else {
    const p = 2 * Math.PI * t / Math.max(.001, cfg.duration), cam = cfg.camera;
    pose.x = cam.amp_x * Math.sin(p);
    pose.y = cam.amp_y * Math.sin(p);
    pose.z = cam.dolly_z * (1 - Math.cos(p)) / 2;
    pose.yaw_deg = cam.yaw_deg * Math.sin(p);
    pose.pitch_deg = cam.pitch_deg * Math.sin(p);
  }
  pose.x += mouseOffset[0]; pose.y += mouseOffset[1];
  return pose;
}

/** Image-plane coordinates are normalized at the resting camera, before base zoom. */
export function projectPoint3D(pos: Point, depth: number, w: number, h: number, focal: number,
  cam: CameraPose, baseZoom: number): Point {
  const x = (pos[0] - .5) * w * depth / focal - cam.x, y = (pos[1] - .5) * h * depth / focal - cam.y, z = depth - cam.z;
  const yaw = -cam.yaw_deg * Math.PI / 180, pitch = -cam.pitch_deg * Math.PI / 180;
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  const rz = cy * z - sy * x, scale = focal * baseZoom * cam.zoom / Math.max(1, sp * y + cp * rz);
  return [w / 2 + (cy * x + sy * z) * scale, h / 2 + (cp * y - sp * rz) * scale];
}

/** Back-project the pointer ray onto the star's constant world-depth plane. */
export function unprojectPoint(pixel: Point, depth: number, w: number, h: number, focal: number, cam: CameraPose, zoom: number): Point {
  const f = focal * cam.zoom * zoom, x = (pixel[0] - w / 2) / f, y = (pixel[1] - h / 2) / f;
  const yaw = cam.yaw_deg * Math.PI / 180, pitch = cam.pitch_deg * Math.PI / 180;
  const ry = Math.cos(pitch) * y - Math.sin(pitch), rz = Math.sin(pitch) * y + Math.cos(pitch);
  const dx = Math.cos(yaw) * x + Math.sin(yaw) * rz, dz = -Math.sin(yaw) * x + Math.cos(yaw) * rz;
  const k = (depth - cam.z) / dz;
  return [clamp(.5 + (dx * k + cam.x) * focal / (w * depth), 0, 1), clamp(.5 + (ry * k + cam.y) * focal / (h * depth), 0, 1)];
}

export function projectPlaneQuad(w: number, h: number, focal: number, z: number, cam: CameraPose, baseZoom: number,
  extra: { scale?: number; offset_x?: number; offset_y?: number } = {}) {
  const project = (x: number, y: number) => projectPoint3D([.5 + (x - .5) * (extra.scale ?? 1) + (extra.offset_x ?? 0) / w,
  .5 + (y - .5) * (extra.scale ?? 1) + (extra.offset_y ?? 0) / h], z, w, h, focal, cam, baseZoom);
  const points = [project(0, 0), project(1, 0), project(1, 1), project(0, 1)];
  return { points, center: project(.5, .5), scale: (points[1][0] - points[0][0]) / w };
}

export function upsertCameraKeyframe(frames: CameraKeyframe[], frame: CameraKeyframe, duration: number) {
  if (!Number.isFinite(frame.t)) return frames;
  const t = clamp(frame.t, 0, duration);
  const i = frames.findIndex(f => Math.abs(f.t - t) <= SNAP + 1e-9);
  if (i >= 0) return frames.map((f, j) => i === j ? { ...frame, t: f.t } : f);
  return [...frames, { ...frame, t }].sort((a, b) => a.t - b.t);
}
export function moveCameraKeyframe(frames: CameraKeyframe[], index: number, time: number, duration: number) {
  if (!frames[index] || !Number.isFinite(time)) return frames;
  const lo = index ? frames[index - 1].t + SNAP : 0;
  const hi = index + 1 < frames.length ? frames[index + 1].t - SNAP : duration;
  if (lo > hi) return frames;
  return frames.map((f, i) => i === index ? { ...f, t: clamp(Math.round(time / SNAP) * SNAP, lo, hi) } : f);
}
export function deleteCameraKeyframe(frames: CameraKeyframe[], index: number) {
  return frames.filter((_, i) => i !== index);
}
