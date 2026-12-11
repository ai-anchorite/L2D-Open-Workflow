import type { Affine, BonePose, Channel, Ease, RigBone, RigClip, RigKey, RigPose, RigProject, RigSolution, Vec2 } from "./rigTypes";

const DEG = Math.PI / 180;
const SNAP = .005;
const identity: Affine = Object.freeze({ a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 });
const zero: BonePose = { dx: 0, dy: 0, rotationDeg: 0 };

export function mulAffine(l: Affine, r: Affine): Affine {
  return {
    a: l.a*r.a + l.c*r.b, b: l.b*r.a + l.d*r.b,
    c: l.a*r.c + l.c*r.d, d: l.b*r.c + l.d*r.d,
    tx: l.a*r.tx + l.c*r.ty + l.tx, ty: l.b*r.tx + l.d*r.ty + l.ty,
  };
}
export function invertAffine(m: Affine): Affine {
  const det = m.a*m.d - m.b*m.c;
  if (det === 0) throw new Error("骨骼变换不可逆");
  return { a: m.d/det, b: -m.b/det, c: -m.c/det, d: m.a/det,
    tx: (m.c*m.ty - m.d*m.tx)/det, ty: (m.b*m.tx - m.a*m.ty)/det };
}
export function transformPoint(m: Affine, [x,y]: Vec2): Vec2 {
  return [m.a*x + m.c*y + m.tx, m.b*x + m.d*y + m.ty];
}
function local(bone: RigBone, pose: BonePose): Affine {
  const angle = (bone.local_rot_deg + pose.rotationDeg) * DEG;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const [sx,sy] = bone.local_scale;
  return { a: cos*sx, b: sin*sx, c: -sin*sy, d: cos*sy,
    tx: bone.local_pos[0] + pose.dx, ty: bone.local_pos[1] + pose.dy };
}
export function solveRig(project: RigProject, pose: RigPose = {}): RigSolution {
  const restWorld: Record<string,Affine> = Object.create(null);
  const poseWorld: Record<string,Affine> = Object.create(null);
  const skinDelta: Record<string,Affine> = Object.create(null);
  const root = { ...identity, tx: project.root_canvas[0], ty: project.root_canvas[1] };
  const extensions: Record<string, Affine> = Object.create(null);
  for (const b of project.bones) {
    const parentRest = restWorld[b.parent] ?? root, parentPose = poseWorld[b.parent] ?? root;
    const offset = Object.hasOwn(pose,b.id) ? pose[b.id] : zero;
    const unchanged = !offset.dx && !offset.dy && !offset.rotationDeg;
    const restLocal = local(b, zero);
    restWorld[b.id] = mulAffine(parentRest, restLocal);
    // Sharing the exact rest matrix avoids roundoff (and an inverse) across resting subtrees.
    const parentStretch = extensions[b.parent];
    if (unchanged && !parentStretch && parentRest === parentPose) {
      poseWorld[b.id] = restWorld[b.id];
      skinDelta[b.id] = identity;
    } else {
      const posed = unchanged ? { ...restLocal } : local(b, offset);
      if (parentStretch) {
        const [x,y] = transformPoint(parentStretch,b.local_pos);
        posed.tx += x-b.local_pos[0]; posed.ty += y-b.local_pos[1];
      }
      poseWorld[b.id] = mulAffine(parentPose, posed);
      skinDelta[b.id] = mulAffine(poseWorld[b.id], invertAffine(restWorld[b.id]));
    }
    const factor = offset.stretch ?? 1;
    if (factor !== 1) {
      const inv = invertAffine(restWorld[b.id]);
      const dx=b.tip_canvas[0]-b.pivot_canvas[0], dy=b.tip_canvas[1]-b.pivot_canvas[1];
      const x=inv.a*dx+inv.c*dy, y=inv.b*dx+inv.d*dy, norm=x*x+y*y;
      if (norm>1e-10) {
        const k=(factor-1)/norm;
        const extension={a:1+k*x*x,b:k*x*y,c:k*x*y,d:1+k*y*y,tx:0,ty:0};
        extensions[b.id]=extension;
        skinDelta[b.id]=mulAffine(mulAffine(poseWorld[b.id],extension),inv);
      }
    }
  }
  return { restWorld, poseWorld, skinDelta };
}

function easeAt(ease: Ease, u: number): number {
  switch (ease) {
    case "step": return 0;
    case "linear": return u;
    case "smooth": return u*u*(3-2*u);
    case "ease_in": return u*u;
    case "ease_out": return 1-(1-u)*(1-u);
  }
}
function sample<T extends number | Vec2>(keys: RigKey<T>[] | undefined, t: number, fallback: T,
  mix: (a:T,b:T,u:number)=>T): T {
  if (!keys?.length) return fallback;
  if (t <= keys[0].t) return keys[0].v;
  for (let i = 1; i < keys.length; i++) {
    const right = keys[i];
    if (t < right.t) {
      const left = keys[i-1];
      return mix(left.v, right.v, easeAt(left.ease, (t-left.t)/(right.t-left.t)));
    }
  }
  return keys[keys.length-1].v;
}
const lerp = (a:number,b:number,u:number) => a+(b-a)*u;
const lerpVec = (a:Vec2,b:Vec2,u:number):Vec2 => [lerp(a[0],b[0],u),lerp(a[1],b[1],u)];
export function evaluateClip(project: RigProject, clip: RigClip, t: number): RigPose {
  const result: RigPose = Object.create(null);
  for (const b of project.bones) {
    const track = clip.tracks[b.id];
    const [dx,dy] = sample(track?.position,t,[0,0],lerpVec);
    result[b.id] = { dx,dy,...(track?.stretch?.length ? {stretch:sample(track.stretch,t,1,lerp)} : {}),rotationDeg:sample(track?.rotation,t,0,lerp) };
  }
  return result;
}

function nearKey(keys: RigKey[], t: number): number {
  let distance = SNAP + 1e-12, index = -1;
  for (let i=0; i<keys.length; i++) {
    const d = Math.abs(t-keys[i].t);
    if (d < distance) { index = i; distance = d; }
  }
  return index;
}
function upsert<T extends number | Vec2>(keys: RigKey<T>[], t:number, v:T, ease?: Ease) {
  const match = nearKey(keys,t);
  if (match >= 0) {
    keys[match].v = v;
    if (ease) keys[match].ease = ease;
  } else {
    const next = keys.findIndex(k=>k.t>t);
    keys.splice(next < 0 ? keys.length : next, 0, {t,v,ease:ease ?? "smooth"});
  }
}
export function setKeyframe(clip:RigClip,id:string,channel:Channel,time:number,value:number | Vec2,ease?:Ease) {
  if (!Number.isFinite(time)) return;
  const t = Math.min(clip.duration, Math.max(0,time));
  if (!Object.hasOwn(clip.tracks,id)) Object.defineProperty(clip.tracks,id,{value:{},enumerable:true,configurable:true,writable:true});
  const track = clip.tracks[id];
  if (channel === "position" && Array.isArray(value) && value.every(Number.isFinite))
    upsert(track.position ??= [], t, [...value] as Vec2, ease);
  if (channel === "stretch" && typeof value === "number" && Number.isFinite(value) && value >= .1 && value <= 4)
    upsert(track.stretch ??= [],t,value,ease);
  if (channel === "rotation" && typeof value === "number" && Number.isFinite(value))
    upsert(track.rotation ??= [], t, value, ease);
}
export function moveKeyframe(clip:RigClip,id:string,channel:Channel,fromTime:number,toTime:number):number {
  const keys = clip.tracks[id]?.[channel] ?? [], i = nearKey(keys,fromTime);
  if (i < 0 || !Number.isFinite(toTime)) return fromTime;
  const min = i ? keys[i-1].t + SNAP : 0;
  const max = i+1 < keys.length ? keys[i+1].t - SNAP : clip.duration;
  if (min <= max) keys[i].t = Math.max(min,Math.min(max,toTime));
  return keys[i].t;
}
export function deleteKeyframe(clip:RigClip,id:string,channel:Channel,t:number) {
  const keys = clip.tracks[id]?.[channel];
  if (!keys) return;
  const i = nearKey(keys,t);
  if (i >= 0) keys.splice(i,1);
}
export function setKeyframeEase(clip:RigClip,id:string,channel:Channel,t:number,ease:Ease) {
  const keys = clip.tracks[id]?.[channel] ?? [], i = nearKey(keys,t);
  if (i >= 0) keys[i].ease = ease;
}

const subtract = (a:Vec2,b:Vec2):Vec2 => [a[0]-b[0],a[1]-b[1]];
const find = (p:RigProject,id:string) => p.bones.find(b=>b.id===id);
function updateLocal(p:RigProject,b:RigBone) {
  b.local_pos = subtract(b.pivot_canvas, find(p,b.parent)?.pivot_canvas ?? p.root_canvas);
  b.pivot_in_root = subtract(b.pivot_canvas,p.root_canvas);
}
export function dragRigBoneHandle(p:RigProject,id:string,handle:"pivot"|"tip",point:Vec2) {
  const b = find(p,id);
  if (!b || !point.every(Number.isFinite)) return;
  if (handle === "pivot") {
    b.pivot_canvas = [...point];
    if (!b.parent) {
      p.root_canvas = [...point];
      for (const part of p.parts) {
        const [x,y,w,h] = part.bounds_canvas;
        part.bounds_in_root = [x-point[0],y-point[1],w,h];
      }
      for (const other of p.bones) updateLocal(p,other);
    } else {
      updateLocal(p,b);
      for (const child of p.bones) if (child.parent === id) updateLocal(p,child);
    }
  } else b.tip_canvas = [...point];
  const [x,y] = subtract(b.tip_canvas,b.pivot_canvas);
  b.length = Math.hypot(x,y);
  b.rest_angle_deg = Math.atan2(y,x)/DEG;
}
export function reparentRigBone(p:RigProject,id:string,parentId:string):boolean {
  const b = find(p,id), parent = find(p,parentId);
  if (!b?.parent || !parent || b.parent === parentId) return false;
  for (let ancestor:RigBone | undefined = parent; ancestor; ancestor=find(p,ancestor.parent))
    if (ancestor.id === id) return false;
  b.parent = parentId;
  updateLocal(p,b);
  const placed = new Set<string>(), ordered:RigBone[] = [];
  function place(bone:RigBone) {
    if (placed.has(bone.id)) return;
    const parentBone = find(p,bone.parent);
    if (parentBone) place(parentBone);
    placed.add(bone.id);
    ordered.push(bone);
  }
  p.bones.forEach(place);
  p.bones = ordered;
  return true;
}
export function addChildRigBone(p:RigProject,parentId:string):string {
  const parent = find(p,parentId);
  if (!parent) throw new Error("请选择父骨骼");
  let n = 1;
  while (find(p,"Bone_"+n)) n++;
  const id = "Bone_"+n;
  const pivot:Vec2 = [...parent.tip_canvas];
  p.bones.push({id,parent:parentId,part_id:"",pivot_canvas:pivot,tip_canvas:[pivot[0]+64,pivot[1]],
    pivot_in_root:subtract(pivot,p.root_canvas),local_pos:subtract(pivot,parent.pivot_canvas),
    local_rot_deg:0,local_scale:[1,1],length:64,rest_angle_deg:0,custom:true,helper:false,pivot_source:"custom"});
  return id;
}
export function deleteCustomRigBone(p:RigProject,id:string):boolean {
  const b = find(p,id);
  if (!b?.custom || !b.parent || p.parts.some(part=>part.mesh?.bone_ids.includes(id))) return false;
  for (const child of p.bones) if (child.parent === id) {
    child.parent = b.parent;
    updateLocal(p,child);
  }
  for (const part of p.parts) if (part.bone_id === id) part.bone_id = b.parent;
  for (const clip of Object.values(p.clips)) delete clip.tracks[id];
  p.bones = p.bones.filter(bone=>bone.id !== id);
  return true;
}


export function blendPoses(from: RigPose, to: RigPose, alpha: number): RigPose {
  const a = Math.max(0, Math.min(1, alpha));
  const w = a * a * (3 - 2 * a);
  const result: RigPose = Object.create(null);
  for (const id of new Set([...Object.keys(from), ...Object.keys(to)])) {
    const left = Object.hasOwn(from, id) ? from[id] : zero;
    const right = Object.hasOwn(to, id) ? to[id] : zero;
    const delta = (((right.rotationDeg - left.rotationDeg) % 360 + 540) % 360) - 180;
    result[id] = { dx: lerp(left.dx, right.dx, w), dy: lerp(left.dy, right.dy, w),
      ...(left.stretch !== undefined || right.stretch !== undefined ? {stretch:lerp(left.stretch ?? 1,right.stretch ?? 1,w)} : {}),
      rotationDeg: left.rotationDeg + delta * w };
  }
  return result;
}

export function isValidClipName(name: string): boolean {
  // Python str.strip uses Unicode White_Space (and C0 separators), not JS trim's BOM.
  return !!name && name !== "RESET" && !/^\p{White_Space}|\p{White_Space}$/u.test(name)
    && !/[./:\\@%"<>|?*\[\]\x00-\x1f]/u.test(name)
    && !/^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[1-9¹²³])$/i.test(name);
}

function orderedClips(entries: [string, RigClip][]): Record<string, RigClip> {
  const clips = Object.fromEntries(entries);
  const names = entries.map(([name]) => name);
  if (Object.keys(clips).every((name, i) => name === names[i])) return clips;

  // Plain objects enumerate integer keys first. Keep numeric renames in their
  // original slot for shortcuts, queue playback and JSON serialization.
  const original = new Set(names);
  return new Proxy(clips, { ownKeys(target) {
    return [...names.filter(name => Object.hasOwn(target, name)),
      ...Object.keys(target).filter(name => !original.has(name))];
  } });
}

export function cloneRigProject(project: RigProject): RigProject {
  const { clips, ...rest } = project;
  return { ...structuredClone(rest), clips: orderedClips(structuredClone(Object.entries(clips))) };
}

export function renameRigClip(project: RigProject, oldName: string, newName: string): boolean {
  if (!Object.hasOwn(project.clips, oldName) || Object.hasOwn(project.clips, newName) || !isValidClipName(newName)) return false;
  project.clips = orderedClips(Object.entries(project.clips).map(([name, clip]) =>
    name === oldName ? [newName, { ...clip, name: newName }] : [name, clip]));
  return true;
}

export function resolveIdleClipName(clips: RigProject["clips"], excludeName: string): string | null {
  if (excludeName !== "idle" && clips.idle?.loop) return "idle";
  return Object.values(clips).find(c => c.loop && c.name !== excludeName)?.name ?? null;
}
