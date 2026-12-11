import { RigMeshSurface } from "./rigMesh";
import { evaluateClip, solveRig, transformPoint } from "./rigKinematics";
import type { Affine, Channel, RigClip, RigPart, RigPose, RigProject, RigSolution, Vec2 } from "./rigTypes";

/** Camera coordinates and all picking tolerances are measured in CSS pixels. */
export interface RigCamera { x: number; y: number; zoom: number }
export interface BoneShape { id: string; helper: boolean; pivot: Vec2; tip: Vec2 }
export interface StageOptions {
  setup: boolean; bones: boolean; helpers: boolean; onion: boolean; ground: boolean;
  weightPart?: string;
  selected: string; tool: Channel;
}

export function canvasToScreen(camera: RigCamera, point: Vec2): Vec2 {
  return [point[0] * camera.zoom + camera.x, point[1] * camera.zoom + camera.y];
}

export function screenToCanvas(camera: RigCamera, point: Vec2): Vec2 {
  return [(point[0] - camera.x) / camera.zoom, (point[1] - camera.y) / camera.zoom];
}

export function zoomAt(camera: RigCamera, screen: Vec2, factor: number): RigCamera {
  const anchor = screenToCanvas(camera, screen);
  const zoom = Math.min(16, Math.max(0.005, camera.zoom * factor));
  return { zoom, x: screen[0] - zoom * anchor[0], y: screen[1] - zoom * anchor[1] };
}

export function centerCamera(size: Vec2, viewport: Vec2, fit = true): RigCamera {
  const zoom = fit ? 0.94 * Math.min(viewport[0] / size[0], viewport[1] / size[1]) : 1;
  return { zoom, x: (viewport[0] - size[0] * zoom) / 2, y: (viewport[1] - size[1] * zoom) / 2 };
}

export function boneShapes(project: RigProject, fk: RigSolution, camera: RigCamera, setup: boolean): BoneShape[] {
  return project.bones.map(bone => {
    const m = fk.poseWorld[bone.id], delta = fk.skinDelta[bone.id];
    const pivot: Vec2 = setup ? bone.pivot_canvas : [m.tx, m.ty];
    // The authored segment already includes the rest plane's tilt and compression.
    const dx = bone.tip_canvas[0] - bone.pivot_canvas[0], dy = bone.tip_canvas[1] - bone.pivot_canvas[1];
    const tip: Vec2 = setup ? bone.tip_canvas : [pivot[0] + delta.a * dx + delta.c * dy, pivot[1] + delta.b * dx + delta.d * dy];
    return { id: bone.id, helper: bone.helper, pivot: canvasToScreen(camera, pivot), tip: canvasToScreen(camera, tip) };
  });
}

const radius = (length: number) => Math.min(7, Math.max(3, length * 0.1));

/** Use the same tapered silhouette used for drawing, with four pixels of pointer slop. */
export function pickBone(shapes: BoneShape[], point: Vec2): string | undefined {
  let best: string | undefined;
  let nearest = Infinity;
  for (const { id, pivot, tip } of shapes) {
    const x = tip[0] - pivot[0], y = tip[1] - pivot[1];
    const length = Math.hypot(x, y);
    const u = length ? Math.max(0, Math.min(1, ((point[0] - pivot[0]) * x + (point[1] - pivot[1]) * y) / length ** 2)) : 0;
    const distance = Math.hypot(point[0] - pivot[0] - u * x, point[1] - pivot[1] - u * y);
    const width = radius(length) * (u < .22 ? u / .22 : (1 - u) / .78);
    if (distance <= width + 4 && distance <= nearest) { nearest = distance; best = id; }
  }
  return best;
}

function drawBone(ctx: CanvasRenderingContext2D, shape: BoneShape, selected: boolean) {
  const { pivot, tip } = shape;
  const x = tip[0] - pivot[0], y = tip[1] - pivot[1];
  const length = Math.hypot(x, y);
  const k = radius(length) / (length || 1);
  const cx = pivot[0] + x * .22, cy = pivot[1] + y * .22;
  ctx.beginPath();
  ctx.moveTo(...pivot);
  ctx.lineTo(cx - y * k, cy + x * k);
  ctx.lineTo(...tip);
  ctx.lineTo(cx + y * k, cy - x * k);
  ctx.closePath();
  ctx.fillStyle = selected ? "#f59e0b80" : "#103342bc";
  ctx.strokeStyle = selected ? "#ffba49" : shape.helper ? "#acd1db" : "#22d3ee";
  ctx.lineWidth = selected ? 2 : 1.25;
  if (shape.helper) ctx.setLineDash([3, 2]);
  ctx.fill(); ctx.stroke(); ctx.setLineDash([]);
  ctx.beginPath(); ctx.arc(...pivot, 2.4, 0, 2 * Math.PI); ctx.fillStyle = ctx.strokeStyle; ctx.fill();
}

function drawGizmo(ctx: CanvasRenderingContext2D, { pivot: [x, y], tip }: BoneShape, options: StageOptions) {
  ctx.lineWidth = 1.5; ctx.strokeStyle = "#ffbe57"; ctx.fillStyle = "#141c24";
  if (options.setup) {
    for (const [px, py] of [[x, y], tip]) {
      ctx.beginPath(); ctx.arc(px, py, 5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
  } else if (options.tool === "stretch") {
    ctx.fillStyle="#fbbf24";ctx.fillRect(tip[0]-5,tip[1]-5,10,10);
  } else if (options.tool === "rotation") {
    ctx.beginPath(); ctx.arc(x, y, 25, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.arc(x + 25, y, 3, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  } else {
    ctx.beginPath(); ctx.moveTo(x - 24, y); ctx.lineTo(x + 24, y);
    ctx.moveTo(x + 20, y - 4); ctx.lineTo(x + 24, y); ctx.lineTo(x + 20, y + 4);
    ctx.moveTo(x, y + 24); ctx.lineTo(x, y - 24);
    ctx.moveTo(x - 4, y - 20); ctx.lineTo(x, y - 24); ctx.lineTo(x + 4, y - 20); ctx.stroke();
  }
}

interface Frame {
  project: RigProject; clip: RigClip; time: number; pose: RigPose; camera: RigCamera;
  viewport: Vec2; textures: Map<string, HTMLImageElement>; options: StageOptions;
}

/** One reusable screen-sized surface for both onion silhouettes. */
export class RigRenderer {
  private meshSurface?: RigMeshSurface;
  private ghost = document.createElement("canvas");
  private parts?: RigPart[];
  private sorted: RigPart[] = [];

  draw(canvas: HTMLCanvasElement, frame: Frame) {
    const { viewport: [w, h], project, camera, options } = frame;
    if (w <= 0 || h <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.round(w * dpr)), height = Math.max(1, Math.round(h * dpr));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const sx = width / w, sy = height / h;
    ctx.resetTransform(); ctx.clearRect(0, 0, width, height);
    if (this.parts !== project.parts) {
      this.parts = project.parts;
      this.sorted = [...project.parts].sort((a, b) => a.z_index - b.z_index);
    }
    const fk = solveRig(project, options.setup ? {} : frame.pose);
    if (options.ground) {
      ctx.setTransform(sx, 0, 0, sy, 0, 0);
      this.floor(ctx, frame, fk.skinDelta);
    }
    const sprites = (target: CanvasRenderingContext2D, deltas: Record<string, Affine>) => {
      for (const part of this.sorted) {
        const image = frame.textures.get(part.file);
        if (!part.visible || !image) continue;
        const m = deltas[part.bone_id];
        const zx = sx * camera.zoom, zy = sy * camera.zoom;
        if(part.mesh && !options.setup) {
          (this.meshSurface ??= new RigMeshSurface()).draw(target,image,part.mesh,deltas,zx,zy,sx*camera.x,sy*camera.y);
          continue;
        }
        target.setTransform(zx * m.a, zy * m.b, zx * m.c, zy * m.d, zx * m.tx + sx * camera.x, zy * m.ty + sy * camera.y);
        target.drawImage(image, ...part.bounds_canvas);
      }
    };
    if (options.onion && !options.setup) {
      if (this.ghost.width !== width) this.ghost.width = width;
      if (this.ghost.height !== height) this.ghost.height = height;
      const layer = this.ghost.getContext("2d");
      if (layer) {
        ctx.resetTransform(); ctx.globalAlpha = .30;
        for (const offset of [-2, 2]) {
          const { duration, fps, loop } = frame.clip;
          let t = frame.time + offset / fps;
          if (loop) t = ((t % duration) + duration) % duration;
          if (t < 0 || t > duration) continue;
          layer.resetTransform(); layer.clearRect(0, 0, width, height);
          sprites(layer, solveRig(project, evaluateClip(project, frame.clip, t)).skinDelta);
          layer.resetTransform(); layer.globalCompositeOperation = "source-in";
          layer.fillStyle = offset < 0 ? "#22d3ee" : "#f59e0b"; layer.fillRect(0, 0, width, height);
          layer.globalCompositeOperation = "source-over";
          ctx.drawImage(this.ghost, 0, 0);
        }
        ctx.globalAlpha = 1;
      }
    }
    sprites(ctx, fk.skinDelta);
    ctx.setTransform(sx, 0, 0, sy, 0, 0);
    if(options.setup && options.weightPart) {
      const mesh=project.parts.find(p=>p.id===options.weightPart)?.mesh;
      if(mesh) {
        ctx.save();ctx.translate(camera.x,camera.y);ctx.scale(camera.zoom,camera.zoom);
        const index=mesh.bone_ids.indexOf(options.selected);
        ctx.lineWidth=.7/camera.zoom;ctx.strokeStyle="#6ee7ec66";ctx.beginPath();
        for(let i=0;i<mesh.triangles.length;i+=3) {
          for(let k=0;k<=3;k++){const n=2*mesh.triangles[i+k%3];
            if(!k)ctx.moveTo(mesh.vertices[n],mesh.vertices[n+1]);else ctx.lineTo(mesh.vertices[n],mesh.vertices[n+1]);}
        }
        ctx.stroke();
        for(let n=0;n<mesh.vertices.length/2;n++){
          let value=0;for(let k=4*n;k<4*n+4;k++)if(mesh.skin_indices[k]===index)value+=mesh.skin_weights[k];
          ctx.fillStyle=`hsl(${225*(1-value)} 90% 55%)`;ctx.beginPath();ctx.arc(mesh.vertices[n*2],mesh.vertices[n*2+1],2.8/camera.zoom,0,2*Math.PI);ctx.fill();
        }
        ctx.restore();
      }
    }
    const shapes = boneShapes(project, fk, camera, options.setup).filter(b => options.helpers || !b.helper || b.id === options.selected);
    const selected = shapes.find(s => s.id === options.selected);
    if (options.bones) {
      for (const shape of shapes) if (shape !== selected) drawBone(ctx, shape, false);
      if (selected) drawBone(ctx, selected, true);
    }
    if (selected) drawGizmo(ctx, selected, options);
  }

  private floor(ctx: CanvasRenderingContext2D, frame: Frame, deltas: Record<string, Affine>) {
    const { camera, project, viewport: [w, h] } = frame;
    const floorY = canvasToScreen(camera, project.root_canvas)[1];
    ctx.fillStyle = "#0b10192b"; ctx.fillRect(0, floorY, w, Math.max(0, h - floorY));
    ctx.fillStyle = "#8499b944"; ctx.fillRect(0, floorY, w, 1);
    let min = Infinity, max = -Infinity, bottom = -Infinity;
    for (const part of this.sorted) {
      if (!part.visible) continue;
      const [x, y, width, height] = part.bounds_canvas;
      const m = deltas[part.bone_id];
      for (const px of [x, x + width]) for (const py of [y, y + height]) {
        const [tx, ty] = transformPoint(m, [px, py]);
        min = Math.min(min, tx); max = Math.max(max, tx); bottom = Math.max(bottom, ty);
      }
    }
    if (max <= min) return;
    const clearance = Math.max(0, project.root_canvas[1] - bottom) / project.canvas_size[1];
    const halfWidth = Math.max(1, (max - min) * camera.zoom * .46 / (1 + clearance));
    ctx.save(); ctx.translate(camera.x + (min + max) * .5 * camera.zoom, floorY);
    ctx.scale(halfWidth, Math.max(3, halfWidth * .065));
    const gradient = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    gradient.addColorStop(0, "rgba(0,0,0," + (.58 / (1 + 5 * clearance)) + ")");
    gradient.addColorStop(1, "transparent");
    ctx.fillStyle = gradient; ctx.fillRect(-1, -1, 2, 2); ctx.restore();
  }
}
