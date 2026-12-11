import { api } from "../api/client";
import { clamp, evaluateCamera, projectPlaneQuad, projectPoint3D, type Point } from "./cutsceneEngine";
import { CutscenePlanes } from "./cutscenePlanes";
import type { CutsceneActor, CutsceneConfig, CutsceneLights } from "./cutsceneTypes";
import { PhysicsRuntime } from "./physics";
import type { Asset, MeshRig, SlotGroup } from "./types";
import { computeFramingCamera, PortraitRenderer } from "./webglRenderer";

function surface(w: number, h: number) {
  const c = document.createElement("canvas"); c.width = w; c.height = h; return c;
}
function glow(ctx: CanvasRenderingContext2D, x: number, y: number, rx: number, ry: number, color: string, strength: number) {
  if (strength <= 0) return;
  ctx.save(); ctx.translate(x, y); ctx.scale(rx, ry); ctx.globalAlpha = clamp(strength, 0, 1);
  const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  g.addColorStop(0, color); g.addColorStop(.25, color + "88"); g.addColorStop(1, color + "00");
  ctx.fillStyle = g; ctx.fillRect(-1, -1, 2, 2); ctx.restore();
}

export class CutsceneRenderer {
  private planes: CutscenePlanes;
  private images = new Map<string, { image: HTMLImageElement; tex: WebGLTexture; blur: number }>();
  private actorId = "";
  private actor?: { renderer: PortraitRenderer; rig: MeshRig; physics: PhysicsRuntime; canvas: HTMLCanvasElement; ready: boolean; slots: Record<string, string> };
  private raw = surface(832, 1248);
  private lit = surface(832, 1248);
  private rim = surface(832, 1248);
  private fx = surface(640, 360);
  private actorTexture: WebGLTexture;
  private fxTexture: WebGLTexture;
  private disposed = false;
  private pendingImages = 0;
  private imageFailed = false;
  private stars: { x: number; y: number; z: number; r: number; phase: number }[] = [];
  private particleKey = "";
  constructor(private canvas: HTMLCanvasElement, cfg: CutsceneConfig, task: string, private portraits: Asset[],
    private onSlots: (groups: SlotGroup[], defaults: Record<string, string>) => void, private onError: (message: string) => void) {
    canvas.width = cfg.width; canvas.height = cfg.height;
    this.planes = new CutscenePlanes(canvas);
    this.actorTexture = this.planes.texture(); this.fxTexture = this.planes.texture();
    for (const file of new Set(cfg.layers.map(l => l.file))) {
      const image = new Image(); this.pendingImages++;
      image.onload = () => {
        if (this.disposed) return; this.pendingImages--;
        this.images.set(file, { image, tex: this.planes.texture(), blur: -1 });
      };
      image.onerror = () => { if (!this.disposed) { this.pendingImages--; this.imageFailed = true; onError("图层加载失败 · " + file); } };
      image.src = "/files/" + [task, cfg.layers_dir, file].flatMap(v => v.split("/")).map(encodeURIComponent).join("/");
    }
  }
  getCanvas() { return this.canvas; }
  ready(cfg: CutsceneConfig) {
    return !this.pendingImages && !this.imageFailed && (!cfg.actor?.enabled ||
      (this.actorId === cfg.actor.asset_id && this.actor?.ready));
  }
  captureActorSnapshotPng() { return this.actor?.ready ? this.raw.toDataURL("image/png").split(",")[1] : undefined; }
  private releaseActor() {
    if (this.actor) { this.actor.renderer.dispose(); this.actor.canvas.getContext("webgl2")?.getExtension("WEBGL_lose_context")?.loseContext(); }
    this.actor = undefined;
  }
  private async mount(id: string) {
    this.releaseActor(); this.actorId = id; this.onSlots([], {});
    const asset = this.portraits.find(a => a.id === id);
    if (!id) return;
    if (!asset) { this.onError("找不到演出立绘 · " + id); return; }
    const generation = ++this.generation;
    try {
      const rig = structuredClone(await api.getMeshRig(id));
      if (this.disposed || id !== this.actorId || generation !== this.generation) return;
      const canvas = surface(832, 1248);
      let failed = false;
      const renderer = new PortraitRenderer(canvas, undefined, e => { failed = true; this.onError(e.message); });
      this.actor = { rig, canvas, renderer, ready: false, slots: { ...rig.active_slots }, physics: new PhysicsRuntime(rig) };
      renderer.resize(832, 1248, 1);
      await renderer.loadRig(rig, asset.task_dir);
      if (this.actor?.renderer !== renderer) return;
      renderer.camera = computeFramingCamera(rig, "full_body", 832, 1248);
      this.actor.ready = !failed;
      this.onSlots(rig.slot_groups ?? [], this.actor.slots);
    } catch (e) { if (!this.disposed && id === this.actorId) this.onError(String(e)); }
  }
  private generation = 0;
  private drawActor(a: CutsceneActor, lights: CutsceneLights | undefined, star: Point, anchor: Point, dt: number, gaze: Point) {
    const live = this.actor; if (!live?.ready) return;
    live.rig.active_slots = { ...live.slots, ...a.slots };
    live.rig.motion_params.waist_wave_amp = a.waist_wave_amp;
    live.rig.motion_params.waist_wave_enabled = true;
    live.renderer.render(live.physics.update(dt, { expression: a.expression, speaking: a.speaking, pointerX: gaze[0], pointerY: gaze[1] }));
    const raw = this.raw.getContext("2d")!, ctx = this.lit.getContext("2d")!;
    const w = this.raw.width, h = this.raw.height;
    raw.clearRect(0, 0, w, h); raw.drawImage(live.canvas, 0, 0);
    ctx.clearRect(0, 0, w, h); ctx.drawImage(this.raw, 0, 0);
    ctx.save(); ctx.globalCompositeOperation = "source-atop"; ctx.globalAlpha = clamp(a.ambient_strength, 0, 1);
    ctx.fillStyle = a.ambient_tint; ctx.fillRect(0, 0, w, h);
    if (lights?.enabled) {
      const angle = Math.atan2(star[1] - anchor[1], star[0] - anchor[0]);
      const rim = this.rim.getContext("2d")!;
      rim.clearRect(0, 0, w, h); rim.drawImage(this.raw, 0, 0);
      rim.save(); rim.globalCompositeOperation = "destination-out";
      rim.drawImage(this.raw, -7 * Math.cos(angle), -7 * Math.sin(angle));
      rim.globalCompositeOperation = "source-in"; rim.fillStyle = lights.color; rim.fillRect(0, 0, w, h); rim.restore();
      ctx.globalAlpha = clamp(a.rim_light * lights.intensity, 0, 1); ctx.drawImage(this.rim, 0, 0);
      ctx.globalAlpha = clamp(a.console_glow * lights.console_intensity, 0, 1);
      const grad = ctx.createLinearGradient(0, h * .48, 0, h);
      grad.addColorStop(0, lights.console_color + "00"); grad.addColorStop(1, lights.console_color);
      ctx.fillStyle = grad; ctx.fillRect(0, 0, w, h);
    }
    ctx.restore(); this.planes.upload(this.actorTexture, this.lit);
  }
  render(cfg: CutsceneConfig, t: number, dt: number, mouse: Point = [0, 0]) {
    const id = cfg.actor?.enabled ? cfg.actor.asset_id : "";
    if (id !== this.actorId) void this.mount(id);
    const cam = evaluateCamera(cfg, t, mouse), w = cfg.width, h = cfg.height;
    const point = (p: Point, z: number) => projectPoint3D(p, z, w, h, cfg.focal_length, cam, cfg.base_zoom);
    const light = cfg.lights?.enabled ? cfg.lights : undefined;
    const star = light ? point(light.pos, light.z) : [0, 0] as Point;
    const a = cfg.actor?.enabled ? cfg.actor : undefined;
    const ctx = this.fx.getContext("2d")!, fw = this.fx.width, fh = this.fx.height;
    const sx = star[0] * fw / w, sy = star[1] * fh / h;
    const screen: Point[] = [[0, 0], [w, 0], [w, h], [0, h]];
    const overlay = () => { this.planes.upload(this.fxTexture, this.fx); this.planes.draw(this.fxTexture, screen); ctx.clearRect(0, 0, fw, fh); };
    this.planes.clear(); ctx.clearRect(0, 0, fw, fh);
    const tau = 2 * Math.PI * t / cfg.duration;
    const jobs = cfg.layers.filter(l => l.visible !== false).map(layer => ({
      z: layer.z, draw: () => {
        const entry = this.images.get(layer.file); if (!entry) return;
        const blur = layer.blur_sigma ?? 0;
        if (entry.blur !== blur) {
          if (blur > 0) {
            const tmp = surface(entry.image.width, entry.image.height), g = tmp.getContext("2d")!;
            g.filter = "blur(" + blur + "px)"; g.drawImage(entry.image, 0, 0); this.planes.upload(entry.tex, tmp);
          } else this.planes.upload(entry.tex, entry.image);
          entry.blur = blur;
        }
        const m = layer.motion;
        const ox = (layer.offset_x ?? 0) + (m?.bob_x ?? 0) * Math.sin(tau * (m?.bob_x_freq ?? 1));
        const oy = (layer.offset_y ?? 0) + (m?.bob_y ?? 0) * Math.sin(tau * (m?.bob_y_freq ?? 1));
        let quad = projectPlaneQuad(w, h, cfg.focal_length, layer.z, cam, cfg.base_zoom, { ...layer, offset_x: ox, offset_y: oy }).points;
        if (m?.rot_deg) {
          const pivot = m.rot_pivot ?? [.5, .5], angle = m.rot_deg * Math.sin(tau * (m.rot_freq ?? 1)) * Math.PI / 180;
          quad = ([[0, 0], [1, 0], [1, 1], [0, 1]] as Point[]).map(([x, y]) => {
            const dx = (x - pivot[0]) * w, dy = (y - pivot[1]) * h, k = layer.scale ?? 1;
            return point([.5 + (pivot[0] - .5 + (dx * Math.cos(angle) - dy * Math.sin(angle)) / w) * k + ox / w,
            .5 + (pivot[1] - .5 + (dx * Math.sin(angle) + dy * Math.cos(angle)) / h) * k + oy / h], layer.z);
          });
        }
        this.planes.draw(entry.tex, quad, clamp((layer.opacity ?? 1) * (1 + (m?.alpha_pulse ?? 0) * Math.sin(tau * (m?.alpha_freq ?? 1))), 0, 1));
      }
    }));
    if (light) jobs.push({
      z: (a?.z ?? light.z) + .01, draw: () => {
        for (let i = 0; i < 7; i++) {
          const end = sx + (i - 4) * 63, grad = ctx.createLinearGradient(sx, sy, end, fh);
          grad.addColorStop(0, light.color + "99"); grad.addColorStop(1, light.color + "00");
          ctx.globalAlpha = clamp(light.rays * light.intensity * .26, 0, 1); ctx.fillStyle = grad;
          ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(end - 12, fh); ctx.lineTo(end + 30, fh); ctx.fill();
        }
        ctx.globalAlpha = 1; glow(ctx, fw * .5, fh * .9, fw * .35, fh * .22, light.console_color, light.console_intensity * .6); overlay();
      }
    });
    if (a) jobs.push({
      z: a.z, draw: () => {
        if (!this.actor?.ready) return;
        const [x, y] = a.anchor, half = a.scale * h / (3 * w);
        this.drawActor(a, light, star, point([x, y - a.scale * .5], a.z), dt, [clamp(cam.x / 35, -1, 1), clamp(cam.y / 12, -1, 1)]);
        this.planes.draw(this.actorTexture, ([[x - half, y - a.scale], [x + half, y - a.scale], [x + half, y], [x - half, y]] as Point[]).map(p => point(p, a.z)));
      }
    });
    jobs.sort((a, b) => b.z - a.z).forEach(j => j.draw());
    if (light) {
      const power = light.intensity * (.94 + .06 * Math.sin(t * light.pulse_speed * 2 * Math.PI));
      glow(ctx, sx, sy, 32, 32, light.color, .7 * power); glow(ctx, sx, sy, 6, 6, "#fff7db", power);
      glow(ctx, sx, sy, 120, 2.4, light.color, power * light.flare);
    }
    const fx = cfg.fx;
    if (fx.type !== "none") {
      const key = [fx.seed, fx.count].join("/");
      if (key !== this.particleKey) {
        let seed = fx.seed;
        const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
        this.stars = Array.from({ length: fx.count }, () => ({ x: rand(), y: rand(), z: 480 + rand() * 2800, r: .5 + rand(), phase: rand() * 6.28 }));
        this.particleKey = key;
      }
      const palette = { starlight_dust: "#e0ebff", canyon_dust: "#e9b788", embers: "#ff8448", fairy_motes: "#8ff4d9", stars: "#ffffff" };
      ctx.fillStyle = palette[fx.type];
      for (const p of this.stars) {
        const drifting = fx.type !== "stars", wrap = (n: number) => ((n % 1) + 1) % 1;
        const x = wrap(p.x + (drifting ? t * .012 * (fx.wind_x ?? 1) : 0));
        const y = wrap(p.y + (drifting ? t * (fx.type === "embers" ? -.028 : .008) * (fx.wind_y ?? 1) : 0));
        const [px, py] = point([x, y], p.z);
        ctx.globalAlpha = clamp((fx.brightness ?? 1) * (.5 + .32 * Math.sin(tau + p.phase)), 0, 1);
        ctx.beginPath(); ctx.arc(px * fw / w, py * fh / h, p.r * clamp(1150 / p.z, .45, 2), 0, 2 * Math.PI); ctx.fill();
      }
      ctx.globalAlpha = 1;
    }
    const vignette = ctx.createRadialGradient(fw / 2, fh / 2, fh * .26, fw / 2, fh / 2, fw * .58);
    vignette.addColorStop(0, "transparent"); vignette.addColorStop(1, "rgba(0,0,0," + cfg.vignette + ")");
    ctx.fillStyle = vignette; ctx.fillRect(0, 0, fw, fh); overlay();
    return star;
  }
  dispose() { this.disposed = true; this.releaseActor(); this.planes.dispose(); this.images.clear(); }
}
