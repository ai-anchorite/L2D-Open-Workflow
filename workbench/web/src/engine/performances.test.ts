import { describe, expect, it } from "vitest";
import { PhysicsRuntime } from "./physics";
import { PortraitPlayback } from "./portraitPlayback";
import { performances, readSequence, samplePerformance, sequenceAt, type PerformanceId } from "./performances";
import type { MeshRig } from "./types";

function rig(): MeshRig {
  return {
    canvas: [1024, 1536], parts: [], physics_chains: [], bones: [], expressions: {}, character_overrides: {},
    motion_params: { active_expression: "calm", auto_blink: false, speaking: false, auto_breath: false,
      waist_wave_enabled: false, head_yaw_max: 10, head_pitch_max: 7, head_roll_max: 5,
      bust_bounce: .2, wind_strength: 0, wind_angle_deg: 0 }
  } as unknown as MeshRig;
}

function at(id: PerformanceId, time: number) {
  return new PhysicsRuntime(rig()).update(1 / 120, { performance: {id, time} });
}

describe("portrait performances", () => {
  it("freezes, resamples backwards and blends interrupts without snapping the arm", () => {
    const player = new PortraitPlayback(rig());
    player.play(["wave"]);
    player.seek(.9);
    const pose = player.update(.1, {});
    expect(player.update(.1, {})).toBe(pose);
    player.seek(2.35);
    expect(player.update(.1, {}).elbowR).toBeLessThan(.2);
    player.seek(.9);
    expect(player.update(.1, {})).toEqual(pose);
    player.play(["look"]);
    expect(player.update(1/60, {}).elbowR).toBeGreaterThan(1.4);
    expect(player.update(.24, {}).elbowR).toBe(0);
    player.play([]);
    expect(player.current).toBeNull();
    expect(player.update(.1, {}).bones.Arm_R.rotation).toBeCloseTo(0);
  });

  it("respects the playback speed, advances clips, and loops the whole sequence", () => {
    const player = new PortraitPlayback(rig());
    player.play(["wink","nod"]);
    player.speed = 1.5;
    player.loop = true;
    for (let i = 0; i < 4; i++) player.update(.25, {});
    expect(player.current).toBe("nod");
    expect(player.progress).toBeCloseTo(.15 / 1.6);
    for (let i = 0; i < 4; i++) player.update(.25, {});
    expect(player.current).toBe("wink");
    expect(player.progress).toBeCloseTo(.05 / 1.35);
  });

  it("lets the eyes lead the turn and keeps a wink independent", () => {
    const pose = at("look", .14);
    expect(Math.abs(pose.gazeX)).toBeGreaterThan(.6);
    expect(Math.abs(pose.yaw)).toBeLessThan(.01);
    const wink = at("wink", .45);
    expect(wink.eyeOpenL).toBeLessThan(.04);
    expect(wink.eyeOpenR).toBeGreaterThan(.7);
  });

  it("bows with fixed feet and bends the waving arm", () => {
    const bow = at("bow", .88);
    expect(bow.bones.Root).toEqual({dx:0,dy:0,rotation:0});
    expect(bow.bones.Chest.dy).toBeGreaterThan(20);
    expect(bow.eyeOpenL).toBeLessThan(.03);
    expect(at("wave", .9).elbowR).toBeGreaterThan(1.4);
  });

  it("returns every action to neutral and samples a playlist at exact boundaries", () => {
    for (const {id, duration} of performances) {
      expect(samplePerformance(id, 0)).toEqual(samplePerformance(id, duration));
      expect(at(id, duration).bones.Hip.dx).toBeCloseTo(0);
    }
    const asset = rig();
    asset.character_overrides.performance_sequence = ["wave", null, "unknown", "wink", "wink"];
    const list = readSequence(asset);
    expect(list).toEqual(["wave","wink","wink"]);
    expect(sequenceAt(list, performances[0].duration)?.id).toBe("wink");
    expect(sequenceAt(list, 100)).toBeUndefined();
  });

  it("uses fallback expressions for empty tables and respects authored values", () => {
    const asset = rig();
    const face = new PhysicsRuntime(asset);
    expect(face.update(.25, {expression:"happy"}).mouthSmile).toBeGreaterThan(.4);
    asset.expressions.happy = {mouth_smile:-.6,mouth_open_bias:0,eye_open_bias:1,brow_angle:0,brow_y:0};
    expect(face.update(.25, {expression:"happy"}).mouthSmile).toBeLessThan(0);
  });
});
