import type { MeshRig, Pose } from "./types";
import { getActiveArmSwayScale } from "./skinning";

export const performances = [
  { id: "wave", label: "挥手", duration: 2.6 },
  { id: "wink", label: "眨单眼", duration: 1.35 },
  { id: "bow", label: "鞠躬", duration: 2.4 },
  { id: "look", label: "侧望回眸", duration: 2.5 },
  { id: "nod", label: "点头", duration: 1.6 },
  { id: "shake", label: "摇头", duration: 1.8 },
  { id: "surprise", label: "惊喜", duration: 1.9 },
  { id: "welcome", label: "展臂", duration: 2.8 },
] as const;

export type PerformanceId = typeof performances[number]["id"];
export interface PerformanceFrame { id: PerformanceId; time: number; speed?: number; from?: Cue }

export function readSequence(rig: MeshRig): PerformanceId[] {
  const list = rig.character_overrides?.performance_sequence;
  return Array.isArray(list) ? list.filter(id => performances.some(p => p.id === id)).slice(0, 16) : [];
}

export function durationOf(id: PerformanceId) {
  return performances.find(p => p.id === id)!.duration;
}

export function sequenceAt(sequence: readonly PerformanceId[], time: number): PerformanceFrame | undefined {
  if (time < 0) return;
  for (const id of sequence) {
    const duration = durationOf(id);
    if (time < duration) return { id, time };
    time -= duration;
  }
}

function ease(value: number) {
  const u = Math.max(0, Math.min(1, value));
  return u * u * (3 - 2 * u);
}

// Positions and angles are normalized against the character's canvas and head limits.
// All tracks return to zero, so clips can be joined without overwriting the resting rig.
export function samplePerformance(id: PerformanceId, time: number) {
  const cue = { yaw:0, pitch:0, roll:0, gazeX:0, gazeY:0, lidL:0, lidR:0, brow:0,
    smile:0, open:0, hush:0, lean:0, drop:0, shrug:0, armR:0, armL:0, elbow:0, wrist:0, tail:0, pullBack:0 };
  if (time <= 0 || time >= durationOf(id)) return cue;
  const beat = (start: number, peak: number, release: number, end: number) =>
    ease((time - start) / (peak - start)) * ease((end - time) / (end - release));
  switch (id) {
    case "wave": {
      const lift = beat(.03, .54, 1.91, 2.52);
      cue.pullBack = beat(0, .41, 2.23, 2.6);
      const wave = Math.sin((time - .53) * 9.5) * beat(.35, .66, 1.72, 2.07);
      cue.armR = 29 * lift;
      cue.elbow = 104 * beat(.11, .67, 1.84, 2.43) + 9 * wave;
      cue.wrist = 11 * lift + 13 * wave;
      cue.roll = -.84 * beat(.22, .73, 1.53, 2.31);
      cue.lidL = beat(.68, .78, 1.02, 1.23);
      cue.smile = .94 * lift;
      cue.brow = .4 * lift;
      cue.lean = -.64 * lift;
      cue.armL = -6 * lift;
      cue.tail = .68 * lift;
      break;
    }
    case "wink": {
      const tilt = beat(0, .39, .65, 1.28);
      cue.roll = .98 * tilt;
      cue.lean = .63 * tilt;
      cue.lidL = beat(.19, .31, .57, .83);
      cue.lidR = .1 * tilt;
      cue.brow = .42 * tilt;
      cue.smile = tilt;
      cue.hush = tilt;
      cue.shrug = .41 * tilt;
      cue.tail = .6 * tilt;
      break;
    }
    case "bow": {
      const dip = beat(.09, .79, 1.25, 2.26);
      cue.pitch = beat(0, .62, 1.39, 2.33);
      cue.gazeY = .93 * beat(0, .24, 1.35, 1.95);
      cue.lidL = cue.lidR = beat(.27, .46, 1.43, 1.76);
      cue.drop = dip;
      cue.armR = -10 * dip;
      cue.armL = 10 * dip;
      cue.smile = .58 * dip;
      cue.hush = beat(0, .26, 1.66, 2.34);
      cue.tail = -dip;
      break;
    }
    case "look": {
      const glance = beat(.17, .71, 1.25, 2.09);
      cue.gazeX = -.97 * beat(0, .14, 1.13, 1.4) + .34 * beat(1.29, 1.5, 1.57, 1.92);
      cue.yaw = -.99 * glance + .13 * beat(1.89, 2.1, 2.13, 2.47);
      cue.roll = -.75 * beat(.33, .86, 1.29, 2.34);
      cue.lean = -.93 * beat(.23, .83, 1.38, 2.35);
      cue.lidL = cue.lidR = beat(1.17, 1.26, 1.31, 1.46);
      cue.smile = .75 * beat(1.35, 1.76, 1.99, 2.47);
      cue.tail = .68 * glance;
      break;
    }
    case "nod": {
      const nod = beat(.07, .39, .43, .76) + .57 * beat(.71, .98, 1.02, 1.45);
      cue.pitch = nod - .16 * beat(0, .08, .1, .25);
      cue.drop = .38 * nod;
      cue.lidL = cue.lidR = .92 * beat(.18, .31, .4, .65);
      cue.smile = .68 * beat(.08, .42, .91, 1.53);
      break;
    }
    case "shake": {
      const shake = Math.sin(time * 9.4) * beat(0, .21, 1.02, 1.72);
      cue.yaw = .93 * shake;
      cue.gazeX = -.5 * shake;
      cue.lean = .34 * shake;
      cue.brow = -.69 * beat(0, .3, 1.1, 1.77);
      cue.lidL = cue.lidR = .38 * beat(.08, .32, .81, 1.32);
      cue.smile = -.6 * beat(.05, .24, 1.2, 1.68);
      break;
    }
    case "surprise": {
      const pop = beat(.09, .29, .43, .93);
      cue.pullBack = .64 * beat(0, .29, .77, 1.86);
      const relax = beat(.55, .96, 1.22, 1.82);
      cue.drop = .1 * beat(0, .09, .1, .17) - .27 * pop + .13 * relax;
      cue.shrug = pop;
      cue.brow = pop;
      cue.pitch = -.82 * pop;
      cue.open = .82 * pop;
      cue.smile = .95 * relax;
      cue.lidL = cue.lidR = -.16 * pop + beat(.76, .89, 1.13, 1.39);
      cue.armR = 12 * pop + 6 * relax;
      cue.armL = -cue.armR;
      cue.tail = pop - .6 * relax;
      break;
    }
    case "welcome": {
      const spread = beat(.2, .86, 1.8, 2.72);
      cue.pullBack = beat(0, .67, 2.07, 2.8);
      cue.armR = 35 * spread;
      cue.armL = -35 * beat(.12, .72, 1.69, 2.6);
      cue.shrug = .44 * spread;
      cue.pitch = -.57 * spread;
      cue.drop = .15 * beat(0, .21, .23, .52);
      cue.smile = .96 * beat(.11, .59, 1.74, 2.77);
      cue.lidL = cue.lidR = beat(.73, .92, 1.22, 1.49);
      cue.tail = spread;
      break;
    }
  }
  return cue;
}

const radians = Math.PI / 180;
type Cue = ReturnType<typeof samplePerformance>;

// A direct button change can interrupt a fully lifted arm. Blend the action
// channels before solving bones, so the hair and sleeve springs follow the turn.
export function sampleFrame(frame: PerformanceFrame, remainder = 0): Cue {
  const t = frame.time - remainder * (frame.speed ?? 1);
  const cue = samplePerformance(frame.id, t);
  if (frame.from && t < .22) {
    const mix = ease(t / .22);
    for (const key of Object.keys(cue) as (keyof Cue)[]) {
      cue[key] = frame.from[key] * (1 - mix) + cue[key] * mix;
    }
  }
  return cue;
}

export function performFace(pose: Pose, rig: MeshRig, cue: Cue) {
  const p = rig.motion_params;
  const blend = (value: number, motion: number, limit = 1) =>
    value * (1 - Math.abs(motion)) + motion * limit;
  pose.yaw = blend(pose.yaw, cue.yaw, p.head_yaw_max * radians);
  pose.pitch = blend(pose.pitch, cue.pitch, p.head_pitch_max * radians);
  pose.roll = blend(pose.roll, cue.roll, p.head_roll_max * radians);
  pose.gazeX = blend(pose.gazeX, cue.gazeX);
  pose.gazeY = blend(pose.gazeY, cue.gazeY);
  pose.eyeOpenL = Math.min(1.2, (pose.eyeOpenL ?? pose.eyeOpen) * (1 - cue.lidL));
  pose.eyeOpenR = Math.min(1.2, (pose.eyeOpenR ?? pose.eyeOpen) * (1 - cue.lidR));
  pose.browY = Math.max(-1, Math.min(1, pose.browY + cue.brow));
  pose.mouthSmile = Math.max(-1, Math.min(1, pose.mouthSmile + cue.smile));
  pose.mouthOpen = Math.max(cue.open, pose.mouthOpen * (1 - cue.hush));
}

export function performBody(pose: Pose, rig: MeshRig, cue: Cue) {
  const bones = pose.bones;
  const height = rig.canvas[1];
  const sway = getActiveArmSwayScale(rig);
  bones.Hip.dx += height * .016 * cue.lean;
  bones.Waist.rotation += .043 * cue.lean;
  bones.Chest.rotation += .058 * cue.lean;
  bones.Chest.dy += height * .032 * cue.drop;
  bones.Neck.dy += height * .011 * cue.drop;
  bones.Head.dy += height * .009 * cue.drop;
  bones.Shoulder_R.dy -= height * .009 * cue.shrug;
  bones.Shoulder_L.dy -= height * .009 * cue.shrug;
  bones.Arm_R.rotation += cue.armR * radians * sway;
  bones.Arm_L.rotation += cue.armL * radians * sway;
  pose.elbowR = cue.elbow * radians * sway;
  pose.wristR = cue.wrist * radians * sway;
  pose.pullBack = cue.pullBack;
}
