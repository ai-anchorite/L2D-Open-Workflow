import { describe, it, expect } from "vitest";
import type { CameraKeyframe, CutsceneConfig } from "./cutsceneTypes";
import { evaluateCamera, projectPoint3D, projectPlaneQuad, unprojectPoint, upsertCameraKeyframe, moveCameraKeyframe, deleteCameraKeyframe } from "./cutsceneEngine";

const cfg: CutsceneConfig = {
  width: 1920, height: 1080, fps: 60, duration: 10, focal_length: 1480, base_zoom: 1.08,
  camera: { amp_x: 24, amp_y: 3.5, dolly_z: 62, yaw_deg: -.68, pitch_deg: .12 }, fx: { type: "none", count: 0, seed: 0 }, vignette: .16,
  layers_dir: "layers", output_dir: "export", output_name: "scene.mp4", qa_dir: "qa", layers: []
};
const rest = evaluateCamera(cfg, 0);
const make = (t: number): CameraKeyframe => ({ ...rest, x: t * 10, t, ease: "smooth" });
describe("镜头取样", () => {
  it("经典循环在整周期闭合，横移镜像、推进对称", () => {
    const a = evaluateCamera(cfg, 2.5), b = evaluateCamera(cfg, 7.5);
    expect(a.x).toBeCloseTo(-b.x); expect(a.z).toBeCloseTo(b.z);
    for (const k of Object.keys(rest) as (keyof typeof rest)[]) expect(evaluateCamera(cfg, 10)[k]).toBeCloseTo(rest[k]);
  });
  it.each([["linear", .25], ["smooth", .15625], ["ease_in", .0625], ["ease_out", .4375]] as const)("插值 %s", (ease, fraction) => {
    const a = { ...make(1), ease }, b = { ...make(5), zoom: 2 };
    const pose = evaluateCamera({ ...cfg, camera_mode: "keyframes", camera_keyframes: [a, b] }, 2);
    expect(pose.x).toBeCloseTo(10 + 40 * fraction); expect(pose.zoom).toBeCloseTo(1 + fraction);
  });
  it("区间外保持最近镜头，单帧亦可预览", () => {
    const c = { ...cfg, camera_mode: "keyframes" as const, camera_keyframes: [make(2), make(6)] };
    expect(evaluateCamera(c, -1).x).toBe(20); expect(evaluateCamera(c, 12).x).toBe(60);
    expect(evaluateCamera({ ...c, camera_keyframes: [make(2)] }, 5, [3, -2])).toMatchObject({ x: 23, y: -2 });
  });
  it("空关键帧回退循环，旧配置不被改写", () => {
    expect(evaluateCamera({ ...cfg, camera_mode: "keyframes" }, 3)).toEqual(evaluateCamera(cfg, 3));
    expect(cfg).not.toHaveProperty("camera_mode");
  });
});
describe("舞台透视", () => {
  it("前景、舷窗、远城依次减小视差与推进缩放", () => {
    const q = [560, 1850, 3200].map(z => projectPlaneQuad(1920, 1080, 1480, z, { ...rest, x: 20, z: 60 }, 1));
    expect(960 - q[0].center[0]).toBeGreaterThan(960 - q[1].center[0]);
    expect(960 - q[1].center[0]).toBeGreaterThan(960 - q[2].center[0]);
    expect(q[0].scale).toBeGreaterThan(q[1].scale); expect(q[1].scale).toBeGreaterThan(q[2].scale);
  });
  it("恒星针孔投影与拖动反投影互逆", () => {
    const cam = { ...rest, x: 22, y: -4, z: 60, yaw_deg: 2, pitch_deg: -1, zoom: 1.05 };
    const s = projectPoint3D([.687, .333], 2800, 1920, 1080, 1480, cam, 1.08);
    const [x, y] = unprojectPoint(s, 2800, 1920, 1080, 1480, cam, 1.08);
    expect(x).toBeCloseTo(.687, 10); expect(y).toBeCloseTo(.333, 10);
    expect(projectPoint3D([.5, .5], 2800, 1920, 1080, 1480, { ...rest, x: 28 }, 1)[0]).toBeCloseTo(960 - 14.8);
  });
  it("旋转产生非矩形四角", () => {
    const q = projectPlaneQuad(1920, 1080, 1480, 1850, { ...rest, yaw_deg: 4 }, 1);
    expect(q.points[0][1]).not.toBeCloseTo(q.points[1][1]);
  });
});
describe("时间轴编辑", () => {
  const frames = [make(0), make(5), make(10)];
  it("插入与替换吸附保持严格递增及源数组", () => {
    const inserted = upsertCameraKeyframe(frames, make(2), 10);
    expect(inserted.map(f => f.t)).toEqual([0, 2, 5, 10]);
    expect(upsertCameraKeyframe(inserted, { ...make(5.019), x: 77 }, 10)[2]).toMatchObject({ t: 5, x: 77 });
    expect(upsertCameraKeyframe(frames, make(80), 10)).toHaveLength(3);
    expect(frames[1]).toEqual(make(5));
  });
  it("拖动夹在相邻帧内且吸附到时间格", () => {
    expect(moveCameraKeyframe(frames, 1, 12, 10)[1].t).toBeCloseTo(9.98);
    expect(moveCameraKeyframe(frames, 1, -1, 10)[1].t).toBeCloseTo(.02);
    expect(moveCameraKeyframe(frames, 1, 2.117, 10)[1].t).toBeCloseTo(2.12);
    expect(moveCameraKeyframe(frames, 0, -9, 10)[0].t).toBe(0);
  });
  it("删除保留其他时间并允许清空", () => {
    expect(deleteCameraKeyframe(frames, 1).map(f => f.t)).toEqual([0, 10]);
    expect(deleteCameraKeyframe([make(0)], 0)).toEqual([]);
  });
});
