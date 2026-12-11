import { getActiveArmSwayScale, solveFK } from "./skinning";
import type { Bone, Expression, MeshRig, Pose } from "./types";

const STEP = 1 / 120;
const RAD = Math.PI / 180;
const neutralExpression: Expression = {
  brow_y: 0, brow_angle: 0, mouth_smile: 0, mouth_open_bias: 0, eye_open_bias: 1,
};
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const approach = (value: number, target: number, rate: number) =>
  value + (target - value) * -Math.expm1(-rate * STEP);

/** Pointer and gaze use [-1, 1], positive right/down. Angle targets use radians.
 * Supply the current input each frame. Expression overrides are additive in WP1 units. */
export interface PhysicsInput {
  grab?: { boneId: string; dx: number; dy: number } | null;
  pointerX?: number;
  pointerY?: number;
  yaw?: number;
  pitch?: number;
  roll?: number;
  gazeX?: number;
  gazeY?: number;
  speaking?: boolean;
  expression?: keyof MeshRig["expressions"];
  overrides?: Partial<Expression>;
}

interface Spring { value: number; velocity: number }
interface Attachment {
  x: number; y: number; angle: number;
  vx: number; vy: number; ax: number; ay: number; omega: number;
  hasVelocity: boolean;
}

function advance(s: Spring, force: number, stiffness: number, damping: number) {
  s.velocity += (force - stiffness * s.value - damping * s.velocity) * STEP;
  s.value += s.velocity * STEP;
}

const spring = (): Spring => ({value: 0, velocity: 0});

function follow(s: Spring, target: number, k: number, c: number) {
  advance(s, target * k, k, c);
  if (!target && Math.abs(s.value) < 1e-7 && Math.abs(s.velocity) < 1e-7)
    s.value = s.velocity = 0;
  return s.value;
}

function transversePull(bone: Bone, grab: NonNullable<PhysicsInput["grab"]>) {
  const sx = bone.tail[0] - bone.head[0], sy = bone.tail[1] - bone.head[1];
  return (sx * grab.dy - sy * grab.dx) / Math.max(1, Math.hypot(sx, sy));
}

const neutral = (): Pose => ({
  bones: {}, yaw: 0, pitch: 0, roll: 0, gazeX: 0, gazeY: 0,
  mouthOpen: 0, mouthSmile: 0, eyeOpen: 1, browY: 0, browAngle: 0,
});

/** Stateful simulation. Rig tuning and hierarchy edits are read live; dt is in seconds. */
export class PhysicsRuntime {
  private pose = neutral();
  private elapsed = 0;
  private phase = 0;
  private remainder = 0;
  private nextBlink: number;
  private eyeBias = 1;
  private mouthBias = 0;
  private speech = 0;
  private previousBones = new Map<string, Bone>();
  private readonly attachments = new WeakMap<Bone, Attachment>();
  private readonly segments = new Map<string, Spring>();
  private readonly grabHeadX = spring();
  private readonly grabHeadY = spring();
  private readonly grabHipX = spring();
  private readonly grabHipY = spring();
  private readonly armSprings = {Arm_L:spring(), Arm_R:spring()};
  private readonly look = {yaw:0, pitch:0, roll:0};
  private releasingBust = false;
  private readonly bustX = { value: 0, velocity: 0 };
  private readonly bustY = { value: 0, velocity: 0 };

  constructor(readonly rig: MeshRig, private readonly random = Math.random) {
    this.nextBlink = this.blinkInterval();
  }

  /** Fixed substeps keep springs stable. A suspended tab resumes with at most 250 ms of catch-up.
   * Returned poses remain valid after subsequent updates. */
  update(dtSeconds: number, input: PhysicsInput = {}): Pose {
    if (!Number.isFinite(dtSeconds) || dtSeconds <= 0) return this.pose;
    this.remainder += Math.min(dtSeconds, 0.25);
    while (this.remainder + 1e-12 >= STEP) {
      this.remainder = Math.max(0, this.remainder - STEP);
      this.elapsed += STEP;
      const next = { ...this.pose, bones: {} as Pose["bones"] };
      this.face(next, input);
      const breath = this.rig.motion_params.auto_breath ? Math.sin(this.elapsed * 1.45) : 0;
      this.spine(next, breath, input.grab);
      this.secondary(next, breath, input.grab);
      this.pose = next;
    }
    return this.pose;
  }

  private blinkInterval() {
    return 2.6 + this.random() * 2.6;
  }

  private face(pose: Pose, input: PhysicsInput) {
    const p = this.rig.motion_params;
    const x = p.mouse_follow ? clamp(input.pointerX ?? 0, -1, 1) : 0;
    const y = p.mouse_follow ? clamp(input.pointerY ?? 0, -1, 1) : 0;
    const targetAngle = (value: number | undefined, pointer: number, maxDeg: number) =>
      clamp(value ?? pointer * maxDeg * RAD, -maxDeg * RAD, maxDeg * RAD);
    const head = input.grab?.boneId === "Head" ? input.grab : null;
    const hx = follow(this.grabHeadX, Math.tanh((head?.dx ?? 0) / 180), 78, 8.2);
    const hy = follow(this.grabHeadY, Math.tanh((head?.dy ?? 0) / 180), 78, 8.2);
    this.look.yaw = approach(this.look.yaw, targetAngle(input.yaw, x, p.head_yaw_max), 8);
    this.look.pitch = approach(this.look.pitch, targetAngle(input.pitch, y, p.head_pitch_max), 8);
    this.look.roll = approach(this.look.roll, targetAngle(input.roll, x * 0.45, p.head_roll_max), 6);
    pose.yaw = this.look.yaw + hx * 22 * RAD;
    pose.pitch = this.look.pitch + hy * 16 * RAD;
    pose.roll = this.look.roll + hx * 14 * RAD;
    pose.gazeX = approach(pose.gazeX, clamp(input.gazeX ?? x, -1, 1), 13);
    pose.gazeY = approach(pose.gazeY, clamp(input.gazeY ?? y, -1, 1), 13);

    const expr = this.rig.expressions[input.expression ?? p.active_expression];
    const target = (key: keyof Expression) =>
      (expr?.[key] ?? neutralExpression[key]) + (input.overrides?.[key] ?? 0);
    pose.browY = approach(pose.browY, target("brow_y"), 7);
    pose.browAngle = approach(pose.browAngle, target("brow_angle"), 7);
    pose.mouthSmile = approach(pose.mouthSmile, target("mouth_smile"), 7);
    this.eyeBias = approach(this.eyeBias, target("eye_open_bias"), 7);
    this.mouthBias = approach(this.mouthBias, target("mouth_open_bias"), 7);

    // A fast closing lid and a slower opening lid meet with zero slope.
    const blinkTime = this.elapsed - this.nextBlink;
    let lid = 1;
    if (blinkTime >= 0.23) this.nextBlink += this.blinkInterval();
    else if (blinkTime >= 0 && p.auto_blink) {
      const t = blinkTime < 0.085 ? 1 - blinkTime / 0.085 : (blinkTime - 0.085) / 0.145;
      lid = t * t * (3 - 2 * t);
    }
    pose.eyeOpen = clamp(lid * this.eyeBias, 0, 1.3);

    const t = this.elapsed;
    const syllable = Math.max(0, 0.28 + 0.45 * Math.sin(17 * t)
      + 0.21 * Math.sin(27.3 * t + 0.7) + 0.12 * Math.sin(8.2 * t));
    const amplitude = (input.speaking ?? p.speaking) ? syllable : 0;
    this.speech = approach(this.speech, amplitude, amplitude > this.speech ? 26 : 14);
    pose.mouthOpen = clamp(this.mouthBias + this.speech, 0, 1);
  }

  private spine(pose: Pose, breath: number, grab: PhysicsInput["grab"]) {
    const p = this.rig.motion_params;
    if (p.waist_wave_enabled) this.phase += STEP * p.waist_wave_speed * 2.1;
    const amplitude = p.waist_wave_enabled ? p.waist_wave_amp : 0;
    const wave = (lag: number) => amplitude * Math.sin(this.phase - lag);
    const put = (id: string, rotation: number, dx = 0, dy = 0) => {
      pose.bones[id] = { rotation, dx, dy };
    };
    const c = clamp(p.waist_counter_ratio ?? 1, 0, 1.5);
    const torso = grab && ["Hip", "Waist", "Chest"].includes(grab.boneId) ? grab : null;
    const gx = follow(this.grabHipX, 65 * Math.tanh((torso?.dx ?? 0) / 65), 64, 7.4);
    const gy = follow(this.grabHipY, 32 * Math.tanh((torso?.dy ?? 0) / 80), 64, 7.4);
    const hip = -.062 * c * wave(.06) - gx * .0016;
    const waist = -.016 * c * wave(.24);
    const chest = .062 * c * wave(.44) + gx * .0014;
    const spineWorld = hip + waist + chest;
    put("Root", 0);
    put("Hip", hip, 34 * wave(0) + gx, 5 * Math.abs(wave(0)) + gy);
    put("Waist", waist);
    put("Chest", chest, 0, -breath * 3.8);
    put("Shoulder_L", -wave(.95) * .028 - breath * .005);
    put("Shoulder_R", -wave(1.02) * .028 + breath * .005);
    const arm = getActiveArmSwayScale(this.rig) * (-spineWorld * .65 + wave(1.15) * .036);
    for (const id of ["Arm_L", "Arm_R"] as const) {
      const bone = grab?.boneId === id && this.rig.bones.find(b => b.id === id);
      const angle = bone && grab ? 38 * RAD * Math.tanh(transversePull(bone, grab) / 180) : 0;
      put(id, arm + follow(this.armSprings[id], angle, 72, 7.8));
    }
    put("Neck", -spineWorld * .45 + pose.roll * .22);
    put("Head", -spineWorld * .55 + .022 * wave(.65) + pose.roll * .78);
  }

  // Differentiate the attachment point in world pixels. Warm-up avoids a synthetic
  // acceleration on the first sample; wrapping avoids a spike at the atan2 branch cut.
  private measure(bone: Bone, x: number, y: number, angle: number): Attachment {
    const old = this.attachments.get(bone);
    if (!old) {
      const first = { x, y, angle, vx: 0, vy: 0, ax: 0, ay: 0, omega: 0, hasVelocity: false };
      this.attachments.set(bone, first);
      return first;
    }
    const vx = (x - old.x) / STEP, vy = (y - old.y) / STEP;
    old.ax = old.hasVelocity ? (vx - old.vx) / STEP : 0;
    old.ay = old.hasVelocity ? (vy - old.vy) / STEP : 0;
    const delta = angle - old.angle;
    old.omega = Math.atan2(Math.sin(delta), Math.cos(delta)) / STEP;
    Object.assign(old, { x, y, angle, vx, vy, hasVelocity: true });
    return old;
  }

  private secondary(pose: Pose, breath: number, grab: PhysicsInput["grab"]) {
    const p = this.rig.motion_params;
    const bones = new Map(this.rig.bones.map(b => [b.id, b]));
    const previousLocals = { ...this.pose.bones };
    // The editor may recycle a deleted link's ID between two rendered frames.
    for (const [id, bone] of this.previousBones) {
      if (bone === bones.get(id)) continue;
      this.segments.delete(id);
      this.attachments.delete(bone);
      delete previousLocals[id];
    }
    this.previousBones = bones;
    // Prior-step secondary poses let new chains attach to an already moving
    // pendulum or bust. All chains sample the same instant, independent of array order.
    const world = solveFK(this.rig, Object.assign(previousLocals, pose.bones));
    const chestBone = bones.get("Chest");
    const chest = world.get("Chest");
    if (chest && chestBone) {
      const [tx, ty] = chestBone.tail;
      const driver = this.measure(chestBone, chest.a * tx + chest.c * ty + chest.tx,
        chest.b * tx + chest.d * ty + chest.ty, Math.atan2(chest.b, chest.a));
      const localX = chest.a * driver.ax + chest.b * driver.ay;
      const localY = chest.c * driver.ax + chest.d * driver.ay;
      const ambient = p.auto_breath || p.waist_wave_enabled;
      const bust = grab?.boneId === "Bust_L" || grab?.boneId === "Bust_R" ? grab : null;
      if (bust) this.releasingBust = true;
      if (ambient || this.releasingBust) {
        const fx = ambient ? -clamp(localX, -2000, 2000) * .05 : 0;
        const fy = ambient ? -clamp(localY, -2500, 2500) * .45 - breath * 380 : 0;
        advance(this.bustX, fx + 36 * Math.tanh((bust?.dx ?? 0) / 200), 160, 18);
        advance(this.bustY, fy + 700 * Math.tanh((bust?.dy ?? 0) / 200), 92, 8.8);
        if (!bust && [this.bustX, this.bustY].every(s => Math.abs(s.value) + Math.abs(s.velocity) < 1e-7))
          this.releasingBust = false;
      } else {
        this.bustX.value = this.bustX.velocity = 0;
        this.bustY.value = this.bustY.velocity = 0;
      }
      const dx = 1.2 * Math.tanh(this.bustX.value / 2.5) * p.bust_bounce;
      const dy = 7.5 * Math.tanh(this.bustY.value / 7.5) * p.bust_bounce;
      for (const [id, sign] of [["Bust_L", 1], ["Bust_R", -1]] as const) {
        pose.bones[id] = { dx, dy, rotation: sign * dy * 0.0025 };
      }
    }

    const wind = p.wind_angle_deg * RAD;
    const t = this.elapsed;
    const gust = p.wind_strength * (1 + 0.48 * Math.sin(1.8 * t)
      + 0.24 * Math.sin(3.7 * t + 0.5));
    for (const chain of this.rig.physics_chains) {
      const root = bones.get(chain.bone_ids[0]);
      const parent = root?.parent && world.get(root.parent);
      if (!root || !parent) continue;
      const [x, y] = root.head;
      const driver = this.measure(root,
        parent.a * x + parent.c * y + parent.tx, parent.b * x + parent.d * y + parent.ty,
        Math.atan2(parent.b, parent.a));
      const limit = Math.max(0, chain.max_angle_deg * RAD
        * (root.role === "cloth_chain" ? p.cloth_sway : p.hair_sway));
      const grabbedIndex = grab ? chain.bone_ids.indexOf(grab.boneId) : -1;
      const grabbedBone = grabbedIndex >= 0 && grab ? bones.get(grab.boneId) : undefined;
      const pull = grabbedBone && grab ? chain.stiffness * 1.45 * limit * 1.15
        * Math.tanh(transversePull(grabbedBone, grab) / 180) : 0;
      let upstreamAngle = 0, upstreamSpeed = 0;
      for (const [k, id] of chain.bone_ids.entries()) {
        const bone = bones.get(id);
        if (!bone) continue;
        let s = this.segments.get(id);
        if (!s) { s = { value: 0, velocity: 0 }; this.segments.set(id, s); }
        const sx = bone.tail[0] - bone.head[0], sy = bone.tail[1] - bone.head[1];
        const length = Math.max(1, Math.hypot(sx, sy));
        const windTorque = (sx * Math.sin(wind) - sy * Math.cos(wind)) / length;
        const turbulence = p.auto_breath ? 0.12 * Math.sin(2.7 * t - 0.6 * k) : 0;
        const inertia = (clamp(driver.ax, -2500, 2500) * sy / length / 160
          - clamp(driver.omega, -8, 8) * 3) * chain.reaction / (1 + k);
        const coupling = k === 0 ? 0 : 0.31 * chain.stiffness * upstreamAngle
          + 2.2 * upstreamSpeed;
        const separation = Math.abs(k - grabbedIndex);
        const grabForce = separation === 0 ? pull : separation === 1 ? .4 * pull : 0;
        const force = grabForce + inertia + coupling + gust * chain.wind_scale * windTorque * 7
          + turbulence + chain.gravity_bias * sx / length;
        advance(s, force, chain.stiffness, chain.damping);
        const angle = limit > 0 ? limit * Math.tanh(s.value / limit) : 0;
        upstreamAngle = angle;
        upstreamSpeed = limit > 0 ? s.velocity * (1 - (angle / limit) ** 2) : 0;
        pose.bones[id] = { rotation: angle, dx: 0, dy: 0 };
      }
    }
  }
}
