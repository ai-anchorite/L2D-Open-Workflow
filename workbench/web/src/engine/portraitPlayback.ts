import { PhysicsRuntime, type PhysicsInput } from "./physics";
import { durationOf, sampleFrame, type PerformanceId } from "./performances";
import type { MeshRig, Pose } from "./types";

export class PortraitPlayback {
  private runtime: PhysicsRuntime;
  private sequence: PerformanceId[] = [];
  private index = 0;
  private time = 0;
  private resample = false;
  private from?: ReturnType<typeof sampleFrame>;
  private pose?: Pose;
  paused = false;
  speed = 1;
  loop = false;

  constructor(private readonly rig: MeshRig) {
    this.runtime = new PhysicsRuntime(rig);
  }

  get current(): PerformanceId | null { return this.sequence[this.index] ?? null; }
  get progress() { return this.current ? this.time / durationOf(this.current) : 0; }

  play(ids: PerformanceId[]) {
    this.from = ids.length && this.current
      ? sampleFrame({id: this.current, time: this.time, from: this.from}) : undefined;
    this.sequence = [...ids];
    this.index = 0;
    this.time = 0;
    this.paused = false;
    this.resample = false;
  }

  seek(seconds: number) {
    if (!this.current) return;
    this.from = undefined;
    this.time = Math.min(durationOf(this.current), Math.max(0, seconds));
    this.paused = true;
    this.resample = true;
  }

  refreshPose() {
    if (this.paused) this.resample = true;
  }

  update(dt: number, base: PhysicsInput): Pose {
    if (this.resample && this.current) {
      // Reintegrate just this clip, including hair and secondary chains. A backwards
      // seek must not inherit the velocity at the previous position.
      this.runtime = new PhysicsRuntime(this.rig);
      this.pose = this.runtime.update(.25, base);
      for (let t = 0; t < this.time; ) {
        const step = Math.min(.25, this.time - t);
        t += step;
        this.pose = this.runtime.update(step, { ...base, performance: { id: this.current, time: t } });
      }
      this.resample = false;
    }
    if (this.paused && this.pose) return this.pose;
    if (this.current) {
      this.time += Math.min(.25, dt) * this.speed;
      if (this.time >= durationOf(this.current)) {
        this.time -= durationOf(this.current);
        this.from = undefined;
        this.index++;
        if (this.loop && !this.current) this.index = 0;
      }
    }
    const performance = this.current ? { id:this.current, time:this.time, speed:this.speed, from:this.from } : undefined;
    this.pose = this.runtime.update(dt, { ...base, performance });
    return this.pose;
  }
}
