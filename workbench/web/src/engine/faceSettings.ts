import type { MeshRig, Vec2, Expression } from "./types";

export type FaceAdjustment = {
  turn?: Vec2;
  gaze?: Vec2;
  eyeL?: number;
  eyeR?: number;
  mouthOpen?: number;
  mouthSmile?: number;
  mouthRound?: number;
  browY?: number;
  browAngle?: number;
};

type Vowel = Required<Pick<FaceAdjustment, "mouthOpen" | "mouthSmile" | "mouthRound">>;
export const visemes = {
  A: { mouthOpen: .94, mouthSmile: .08, mouthRound: .05 },
  I: { mouthOpen: .22, mouthSmile: .26, mouthRound: -.90 },
  U: { mouthOpen: .34, mouthSmile: -.05, mouthRound: .96 },
  E: { mouthOpen: .53, mouthSmile: .21, mouthRound: -.58 },
  O: { mouthOpen: .74, mouthSmile: 0, mouthRound: .83 },
} satisfies Record<"A" | "I" | "U" | "E" | "O", Vowel>;

function validPoint(value: unknown) {
  return Array.isArray(value) && value.length === 2 &&
    value.every(n => Number.isFinite(n) && Math.abs(n) <= 1);
}

export function faceControls(rig: MeshRig): FaceAdjustment | undefined {
  const value = rig.character_overrides?.face_controls as FaceAdjustment | undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  if (value.turn !== undefined && !validPoint(value.turn)) return;
  if (value.gaze !== undefined && !validPoint(value.gaze)) return;
  for (const eye of [value.eyeL, value.eyeR]) {
    if (eye !== undefined && (!Number.isFinite(eye) || eye < 0 || eye > 1.2)) return;
  }
  const open = value.mouthOpen;
  if (open !== undefined && (!Number.isFinite(open) || open < 0 || open > 1)) return;
  for (const channel of [value.mouthSmile, value.mouthRound, value.browY, value.browAngle]) {
    if (channel !== undefined && (!Number.isFinite(channel) || Math.abs(channel) > 1)) return;
  }
  return value;
}

/** Undefined releases only that channel. Zero is a deliberate manual pose. */
export function setFaceControls(rig: MeshRig, patch: FaceAdjustment) {
  const next = { ...faceControls(rig), ...patch };
  for (const key of Object.keys(next) as (keyof FaceAdjustment)[]) {
    if (next[key] === undefined) delete next[key];
  }
  if (Object.keys(next).length) rig.character_overrides.face_controls = next;
  else delete rig.character_overrides.face_controls;
}

export function expressionOffsets(rig: MeshRig) {
  return rig.character_overrides.expression_offsets as Partial<Expression> | undefined;
}
