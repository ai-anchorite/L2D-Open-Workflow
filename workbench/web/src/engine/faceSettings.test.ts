import { describe, expect, it } from "vitest";
import { faceControls, setFaceControls, visemes } from "./faceSettings";
import { PhysicsRuntime } from "./physics";
import type { MeshRig } from "./types";

function fixture(): MeshRig {
  return {
    canvas: [1024, 1536], parts: [], physics_chains: [], bones: [], expressions: {}, character_overrides: {},
    motion_params: { active_expression: "calm", auto_blink: false, speaking: false, auto_breath: false,
      waist_wave_enabled: false, head_yaw_max: 10, head_pitch_max: 7, head_roll_max: 5,
      bust_bounce: .2, wind_strength: 0, wind_angle_deg: 0 }
  } as unknown as MeshRig;
}

describe("manual facial controls", () => {
  it("checks channel ranges and rejects non-finite or malformed saved controls", () => {
    const rig = fixture();
    for (const invalid of [
      [], { mouthOpen: -.1 }, { mouthOpen: 1.1 }, { mouthSmile: 1.5 }, { mouthRound: "0" },
      { browY: NaN }, { browAngle: Infinity }, { eyeL: 1.3 }, { turn: [0,2] },
    ]) {
      rig.character_overrides.face_controls = invalid;
      expect(faceControls(rig)).toBeUndefined();
    }
    const valid = { mouthOpen: 1, mouthSmile: -1, mouthRound: 1, browY: 0, browAngle: -1, eyeR: 1.2 };
    rig.character_overrides.face_controls = valid;
    expect(faceControls(rig)).toEqual(valid);
  });

  it("sets all three vowel channels together, preserves other channels and clears independent edits", () => {
    const rig = fixture();
    const fixed = { eyeR: 0, browAngle: -.6, gaze: [.2, 0] as [number, number] };
    setFaceControls(rig, fixed);
    expect(Object.keys(visemes)).toEqual(["A","I","U","E","O"]);
    for (const shape of Object.values(visemes)) {
      setFaceControls(rig, shape);
      expect(faceControls(JSON.parse(JSON.stringify(rig)))).toEqual({ ...fixed, ...shape });
    }
    expect(visemes.I.mouthRound).toBeLessThan(0);
    expect(visemes.U.mouthRound).toBeGreaterThan(0);
    expect(visemes.A.mouthOpen).toBeGreaterThan(visemes.O.mouthOpen);
    setFaceControls(rig, { mouthOpen: undefined, mouthSmile: undefined, mouthRound: undefined });
    expect(faceControls(rig)).toEqual(fixed);
    setFaceControls(rig, { eyeR: undefined, browAngle: undefined, gaze: undefined });
    expect(rig.character_overrides).not.toHaveProperty("face_controls");
  });

  it("lets an explicit zero hold through speech and actions without polluting automatic expression state", () => {
    const rig = fixture();
    rig.character_overrides.face_deformers = { enabled: true };
    const runtime = new PhysicsRuntime(rig);
    const zero = { mouthOpen: 0, mouthSmile: 0, mouthRound: 0, browY: 0, browAngle: 0 };
    const pose = runtime.update(.25, { speaking: true, expression: "happy", faceControls: zero,
      performance: { id: "surprise", time: .35 } });
    expect(pose).toMatchObject(zero);
    const next = runtime.update(1/120, { speaking: true, expression: "happy" });
    expect(next.mouthSmile).toBeGreaterThan(.6);
    expect(next.mouthOpen).toBeGreaterThan(0);
    expect(next.browY).toBeGreaterThan(0);
  });

  it("applies rounding only on enabled rigs and releases it when the feature is disabled", () => {
    const rig = fixture();
    const runtime = new PhysicsRuntime(rig);
    const manual = { ...visemes.U, browY: -.4, browAngle: .8 };
    const legacy = runtime.update(.1, { faceControls: manual });
    expect(legacy.mouthRound ?? 0).toBe(0);
    expect(legacy.mouthOpen).toBe(manual.mouthOpen);
    rig.character_overrides.face_deformers = { enabled: true };
    expect(runtime.update(.1, { faceControls: manual })).toMatchObject(manual);
    const speech = runtime.update(.1, { speaking: true });
    expect(Math.abs(speech.mouthRound!)).toBeGreaterThan(0);
    expect(Math.abs(speech.mouthRound!)).toBeLessThan(.4);
    rig.character_overrides.face_deformers = { enabled: false };
    expect(runtime.update(.1, { faceControls: manual }).mouthRound ?? 0).toBe(0);
  });
});
