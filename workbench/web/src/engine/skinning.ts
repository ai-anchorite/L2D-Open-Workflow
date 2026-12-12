import type { Bone, Mesh, MeshRig, Pose, RigPart, SlotGroup, Vec2 } from './types'
import {faceEnabled, faceRig, deformFaceStack} from "./faceDeformers"
import { writeLockedRow } from './weightLocks'
import {headLayer, headProjection, layerOffset, type Projection} from './headTurn'

export function activeOption(rig: MeshRig, group: SlotGroup) {
  return group.options.find(o => o.id === rig.active_slots?.[group.id])
    ?? group.options.find(o => o.id === group.default_option) ?? group.options[0]
}

export function activeOverrides(rig: MeshRig) {
  return (rig.slot_groups ?? []).map(group => activeOption(rig, group)?.parts ?? {})
}

type EffectivePart = RigPart & { slotMesh?: boolean }

export function resolveActiveParts(rig: MeshRig): EffectivePart[] {
  const overrides = activeOverrides(rig)
  return rig.parts.map(base => {
    let part: EffectivePart = base
    for (const option of overrides) {
      const ov = option[base.id]
      if (ov) part = { ...part, ...ov,
        underlay_file: ov.underlay_file ?? (ov.file && ov.file !== part.file ? undefined : part.underlay_file),
        hd_file: ov.hd_file ?? (ov.file && ov.file !== part.file ? undefined : part.hd_file),
        visible: base.visible && (ov.visible ?? part.visible),
        slotMesh: ov.mesh ? ov.mesh !== base.mesh : part.slotMesh }
    }
    return part
  })
}

export function getActivePartMesh(rig: MeshRig, partId: string): Mesh | undefined {
  return resolveActiveParts(rig).find(part => part.id === partId)?.mesh
}

export function getActiveArmSwayScale(rig: MeshRig): number {
  for (const parts of activeOverrides(rig)) {
    for (const ov of Object.values(parts)) if (ov.arm_sway_scale !== undefined) return ov.arm_sway_scale
  }
  return 1
}

/** Canvas-space delta: x' = ax + cy + tx, y' = bx + dy + ty. */
export interface Affine { a: number; b: number; c: number; d: number; tx: number; ty: number }
const identity: Affine = Object.freeze({ a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 })
const clamp01 = (value: number) => Math.max(0, Math.min(1, value))

export function transformPoint(m: Affine, x: number, y: number): Vec2 {
  return [m.a*x + m.c*y + m.tx, m.b*x + m.d*y + m.ty]
}

const grabRoles = new Set(['earring', 'hair_chain', 'cloth_chain', 'bust', 'arm'])
const torsoIds = new Set(['Hip', 'Waist', 'Chest'])

export function pickGrabBone(rig: MeshRig, world: ReadonlyMap<string, Affine>, canvasX: number, canvasY: number) {
  let best: { boneId: string; role: string; anchor: Vec2 } | null = null
  let bestScore = Infinity, bestDetail = false
  for (const bone of rig.bones) {
    const matrix = world.get(bone.id)
    if (!matrix || bone.role === 'root' || bone.id === 'Root') continue
    const target = bone.id === 'Neck' ? rig.bones.find(b => b.id === 'Head') : bone
    if (!target) continue
    const detail = target.id === 'Head' || grabRoles.has(target.role)
      || ['Arm_L', 'Arm_R', 'Bust_L', 'Bust_R'].includes(target.id)
    if (!detail && !torsoIds.has(target.id)) continue
    const [x, y] = transformPoint(matrix, ...bone.head)
    const [tx, ty] = transformPoint(matrix, ...bone.tail)
    const sx = tx - x, sy = ty - y, length2 = sx*sx + sy*sy
    const t = length2 ? clamp01(((canvasX-x)*sx + (canvasY-y)*sy) / length2) : 0
    const anchor: Vec2 = [x + t*sx, y + t*sy]
    const distance = Math.hypot(canvasX-anchor[0], canvasY-anchor[1])
    if (distance > Math.min(140, Math.max(48, bone.radius * 1.05))) continue
    const score = distance * (detail ? .62 : 1)
    if (score < bestScore || (score === bestScore && detail && !bestDetail)) {
      bestScore = score
      bestDetail = detail
      best = { boneId: target.id, role: target.role, anchor }
    }
  }
  return best
}

/** Rest axes follow the canvas. Rotation is clockwise in radians, offsets are parent-local pixels. */
export function solveFK(rig: MeshRig, locals: Pose['bones'] = {}): Map<string, Affine> {
  const world = new Map<string, Affine>()
  for (const bone of rig.bones) {
    const parent = (bone.parent && world.get(bone.parent)) || identity
    const local = locals[bone.id]
    if (!local || (!local.rotation && !local.dx && !local.dy)) {
      world.set(bone.id, parent)
      continue
    }
    const [x, y] = bone.head
    const c = Math.cos(local.rotation), s = Math.sin(local.rotation)
    const tx = (1-c)*x + s*y + local.dx, ty = -s*x + (1-c)*y + local.dy
    world.set(bone.id, {
      a: parent.a*c + parent.c*s, c: parent.c*c - parent.a*s,
      b: parent.b*c + parent.d*s, d: parent.d*c - parent.b*s,
      tx: parent.a*tx + parent.c*ty + parent.tx,
      ty: parent.b*tx + parent.d*ty + parent.ty,
    })
  }
  return world
}

type VertexBuffer = Float32Array | Float64Array

function faceCageFrame(rig: MeshRig) {
  const fb = rig.parts.find(p => p.id === 'face_base')?.bounds
  const cx = fb ? fb[0] + fb[2] * 0.5 : rig.anchors.head_pivot[0]
  const cy = fb ? fb[1] + fb[3] * 0.52 : rig.anchors.head_pivot[1] - 110
  const radius = Math.max(1, (fb ? fb[2] : rig.canvas[0] * 0.2) * 0.52)
  return { cx, cy, radius }
}

/** Cohesive 2.5D head-cylinder offset shared by face parts, bangs, side locks, hairpin, and upper back hair. */
function head25DOffset(
  x: number, y: number, cx: number, cy: number, radius: number,
  yaw: number, pitch: number, depth: number, layerDepth: number, px: number, py: number,
): Vec2 {
  const sinY = Math.sin(yaw), sinP = Math.sin(pitch)
  const u = x - cx, v = y - cy
  const lateral = Math.tanh(u / (radius * 1.15))
  const domeZ = radius * (1 - 0.65 * lateral * lateral) * 0.22
  const dx = depth * (
    u * (Math.cos(yaw * 0.52) - 1 - 0.09 * sinY * lateral)
    + (domeZ + layerDepth * radius * 0.26) * sinY
    + px * sinY * 18
  )
  const dy = depth * (
    v * (Math.cos(pitch * 0.52) - 1)
    + (domeZ * 0.8 + layerDepth * radius * 0.22) * sinP
    + py * sinP * 14
  )
  return [dx, dy]
}

function faceLayerDepth(partId: string): number {
  if (partId === 'face_base') return 0.05
  if (partId.endsWith('_sclera') || partId.endsWith('_iris')) return 0.30
  if (partId.endsWith('_lashes')) return 0.32
  if (partId.startsWith('brow_') || partId === 'mouth') return 0.34
  if (partId === 'hairpin_crescent') return 0.40
  return 0.24
}

export function eyeOpenness(partId: string, pose?: Pose): number {
  const shared = pose?.eyeOpen ?? 1
  if (partId.startsWith('eye_L_')) return pose?.eyeOpenL ?? shared
  if (partId.startsWith('eye_R_')) return pose?.eyeOpenR ?? shared
  return shared
}

export function closedLashMix(openness: number): number {
  const t = clamp01((openness - .08) / (.34 - .08))
  return 1 - t * t * (3 - 2 * t)
}

function deformFace(rig: MeshRig, part: RigPart, head: Affine, pose: Pose | undefined, out: VertexBuffer) {
  const vertices = part.mesh.vertices
  const [px, py] = part.pivot
  const { cx, cy, radius } = faceCageFrame(rig)
  const [, , width, height] = part.bounds
  const depth = rig.motion_params.face_3d_depth
  const yaw = pose?.yaw ?? 0, pitch = pose?.pitch ?? 0
  const eye = part.id.endsWith('_iris') || part.id.endsWith('_sclera')
  const iris = eye && part.id.endsWith('_iris')
  const lashes = part.id.endsWith('_lashes')
  const clipParent = part.clip_to ? rig.parts.find(p => p.id === part.clip_to) : undefined
  const scleraId = lashes ? part.id.replace(/_lashes$/, '_sclera') : undefined
  const sclera = scleraId ? rig.parts.find(p => p.id === scleraId) : clipParent
  const eyeY = sclera?.pivot[1] ?? py
  const scleraW = clipParent ? clipParent.bounds[2] : width
  const scleraH = clipParent ? clipParent.bounds[3] : height
  const openness = eyeOpenness(part.id, pose)
  const eyeScale = 0.04 + 0.96 * Math.min(1.12, Math.max(0, openness))
  // Closed lash art is authored in its final position. Release the open mesh as it fades in.
  const lashMix = lashes && part.variants.closed ? closedLashMix(openness) : 0
  const lashScale = Math.max(.24, eyeScale) * (1 - lashMix) + lashMix
  const brow = part.id.startsWith('brow_')
  const browRotation = (pose?.browAngle ?? 0) * (part.id.endsWith('_L') ? 1 : -1) * Math.PI / 20
  const browCos = Math.cos(browRotation), browSin = Math.sin(browRotation)
  const lipAngle = part.lip_tilt_deg * Math.PI / 180
  const lipCos = Math.cos(lipAngle), lipSin = Math.sin(lipAngle)
  const mouthOpen = pose?.mouthOpen ?? 0, smile = pose?.mouthSmile ?? 0

  // Clipped irises MUST inherit their sclera's exact 2.5D depth & parallax so they never drift out of the sclera mask!
  const effectiveParallaxX = clipParent ? clipParent.parallax[0] + part.parallax[0] : part.parallax[0]
  const effectiveParallaxY = clipParent ? clipParent.parallax[1] + part.parallax[1] : part.parallax[1]
  const layerDepth = faceLayerDepth(clipParent ? clipParent.id : part.id)
  const pinParallaxX = part.id === 'hairpin_crescent' ? 0.55 : effectiveParallaxX
  const pinParallaxY = part.id === 'hairpin_crescent' ? 0.35 : effectiveParallaxY

  for (let i = 0; i < vertices.length; i += 2) {
    let x = vertices[i], y = vertices[i + 1]
    if (eye && pose) {
      if (iris) {
        x += Math.max(-1, Math.min(1, pose.gazeX)) * scleraW * 0.14
        y += Math.max(-1, Math.min(1, pose.gazeY)) * scleraH * 0.10
      }
      y += (eyeScale - 1) * (y - eyeY)
    } else if (lashes && pose) {
      y += (lashScale - 1) * (y - eyeY)
    } else if (brow && pose) {
      const bx = x - px, by = y - py
      x += (browCos - 1) * bx - browSin * by
      y += browSin * bx + (browCos - 1) * by - pose.browY * height * 0.20
    } else if (part.id === 'mouth' && (mouthOpen || smile)) {
      // Open along the lip normal; keep the upper lip pinned in its tilted frame.
      const u = (x - px) * lipCos + (y - py) * lipSin
      const v = -(x - px) * lipSin + (y - py) * lipCos
      const du = u * (0.07 * smile - 0.05 * mouthOpen)
      const dv = 0.32 * mouthOpen * Math.max(0, v) - smile * height * 0.08 * (2 * u / Math.max(1, width)) ** 2
      x += lipCos * du - lipSin * dv
      y += lipSin * du + lipCos * dv
    }
    if (yaw || pitch) {
      const [hdx, hdy] = head25DOffset(
        x, y, cx, cy, radius, yaw, pitch, depth, layerDepth, pinParallaxX, pinParallaxY,
      )
      x += hdx
      y += hdy
    }
    out[i] = head.a * x + head.c * y + head.tx
    out[i + 1] = head.b * x + head.d * y + head.ty
  }
}

// Move an attachment at its pivot so a wide, rigid ornament keeps its silhouette.
// The palette applies the shift with the existing painted weights, including for
// attachments with a secondary chain. The FK hierarchy is parent-first.
function projectHeadAttachment(rig: MeshRig, part: RigPart, palette: Affine[], head: Affine,
  yaw: number, pitch: number, depth: number, project?:Projection) {
  const attached = new Set(['Head'])
  for (const bone of rig.bones) {
    if (bone.parent && attached.has(bone.parent)) attached.add(bone.id)
  }
  const ids = part.mesh.bone_ids
  if (!ids.some(id => attached.has(id))) return
  const { cx, cy, radius } = faceCageFrame(rig)
  const [dx, dy] = project ? project("mount",...part.pivot) : head25DOffset(...part.pivot, cx, cy, radius, yaw, pitch, depth,
    faceLayerDepth(part.id), ...part.parallax)
  const tx = head.a * dx + head.c * dy, ty = head.b * dx + head.d * dy
  for (let i = 0; i < ids.length; ++i) {
    if (!attached.has(ids[i])) continue
    const m = palette[i]
    palette[i] = { ...m, tx: m.tx + tx, ty: m.ty + ty }
  }
}

export function deformPart<T extends VertexBuffer>(rig: MeshRig, part: RigPart,
  world: ReadonlyMap<string, Affine>, pose: Pose | undefined, out: T): T
export function deformPart(rig: MeshRig, part: RigPart,
  world: ReadonlyMap<string, Affine>, pose?: Pose): Float64Array
export function deformPart(rig: MeshRig, part: RigPart, world: ReadonlyMap<string, Affine>,
  pose?: Pose, out: VertexBuffer = new Float64Array(part.mesh.vertices.length)): VertexBuffer {
  const mesh = part.mesh
  if (out.length !== mesh.vertices.length) throw new Error('Vertex buffer length differs from mesh')
  if (mesh.deform_mode === 'face_cage') {
    const head = world.get('Head') ?? identity
    if (pose && faceEnabled(rig) && deformFaceStack(rig, part, head, pose, out)) return out
    deformFace(rig, part, head, pose, out)
    return out
  }
  const palette = mesh.bone_ids.map(id => world.get(id) ?? identity)
  const yaw = pose?.yaw ?? 0, pitch = pose?.pitch ?? 0
  const depth = rig.motion_params.face_3d_depth
  const isHeadHair = part.id === 'hair_bangs' || part.id === 'hair_side_L' || part.id === 'hair_side_R'
    || part.id === 'back_hair' || part.id === 'earring_L' || part.id === 'earring_R'
  const headM = world.get('Head') ?? identity
  const project=headProjection(rig,pose)
  const layer=project && headLayer(part.id)
  const shift=project && layer && layerOffset(project,layer,part)
  const frame = !shift && isHeadHair && (yaw || pitch) ? faceCageFrame(rig) : undefined
  const anchor=frame && faceEnabled(rig)?faceRig(rig).anchor:0
  if (!shift && !isHeadHair && depth && (yaw || pitch))
    projectHeadAttachment(rig, part, palette, headM, yaw, pitch, depth,project)

  for (let i = 0; i < mesh.vertices.length; i += 2) {
    const x = mesh.vertices[i], y = mesh.vertices[i + 1]
    let dx = 0, dy = 0
    // Blend displacements to preserve exact rest coordinates even for rounded JSON weights.
    for (let j = i * 2; j < i * 2 + 4; ++j) {
      const w = mesh.skin_weights[j], m = palette[mesh.skin_indices[j]]
      dx += w * ((m.a - 1) * x + m.c * y + m.tx)
      dy += w * (m.b * x + (m.d - 1) * y + m.ty)
    }
    if(shift){
      const [sx,sy]=shift(x,y)
      dx+=headM.a*sx+headM.c*sy
      dy+=headM.b*sx+headM.d*sy
    }else if (frame) {
      let layerDepth = 0, px = 0, py = 0, influence = 1
      if (part.id === 'hair_bangs') {
        layerDepth = 0.40; px = 0.55; py = 0.35
      } else if (part.id === 'hair_side_L' || part.id === 'hair_side_R') {
        layerDepth = 0.24; px = 0.35; py = 0.22
        influence = clamp01(1 - Math.max(0, y - part.bounds[1]) / Math.max(1, part.bounds[3] * 1.45))
      } else if (part.id === 'earring_L' || part.id === 'earring_R') {
        layerDepth = -0.10; px = -0.12; py = 0.08
      } else if (part.id === 'back_hair') {
        layerDepth = -0.35; px = -0.25; py = -0.10
        influence = clamp01(1 - Math.max(0, y - frame.cy) / Math.max(1, part.bounds[3] * 0.65))
      }
      // Preserve shoulder coverage when a cropped hair layer has a cutout
      // behind the neck. Chain motion remains independent from head parallax.
      if (anchor && (part.id.startsWith('hair_side_') || part.id==='back_hair'))
        influence *= 1-anchor*clamp01((y-frame.cy)/frame.radius)
      if (influence > 0.001) {
        const [hdx, hdy] = head25DOffset(
          x, y, frame.cx, frame.cy, frame.radius, yaw, pitch, depth, layerDepth, px, py,
        )
        // Rotate 2.5D offset into Head's current world orientation
        dx += influence * (headM.a * hdx + headM.c * hdy)
        dy += influence * (headM.b * hdx + headM.d * hdy)
      }
    }
    out[i] = x + dx
    out[i + 1] = y + dy
  }
  return out
}

type Influence = [index: number, weight: number]

function writeWeights(mesh: Mesh, vertex: number, scores: Influence[], fallback = 0) {
  const top = scores.filter(([, w]) => w > 0).sort((a, b) => b[1] - a[1]).slice(0, 4)
  if (!top.length) top.push([fallback, 1])
  const sum = top.reduce((s, entry) => s + entry[1], 0)
  let prefix = 0
  for (let slot = 0; slot < 4; ++slot) {
    const entry = top[slot], i = 4 * vertex + slot
    mesh.skin_indices[i] = entry?.[0] ?? 0
    // Store the residual last so the same left-to-right sum is exactly 1.
    const w = !entry ? 0 : slot === top.length - 1 ? 1 - prefix : Math.min(1 - prefix, entry[1] / sum)
    mesh.skin_weights[i] = w
    prefix += w
  }
}

function influences(mesh: Mesh, vertex: number): Map<number, number> {
  const result = new Map<number, number>()
  for (let j = vertex * 4; j < vertex * 4 + 4; ++j) {
    const key = mesh.skin_indices[j]
    if (mesh.skin_weights[j] > 0) result.set(key, (result.get(key) ?? 0) + mesh.skin_weights[j])
  }
  return result
}

function neighbors(mesh: Mesh): Set<number>[] {
  const adjacent = Array.from({ length: mesh.vertices.length / 2 }, () => new Set<number>())
  for (let k = 0; k < mesh.triangles.length; k += 3) {
    for (let e = 0; e < 3; ++e) {
      const a = mesh.triangles[k + e], b = mesh.triangles[k + (e + 1) % 3]
      adjacent[a].add(b)
      adjacent[b].add(a)
    }
  }
  return adjacent
}

function boneSegmentDist(x: number, y: number, bone: Bone): number {
  const u = x - bone.head[0], v = y - bone.head[1]
  const vx = bone.tail[0] - bone.head[0], vy = bone.tail[1] - bone.head[1]
  const t = clamp01((u * vx + v * vy) / Math.max(1e-12, vx * vx + vy * vy))
  return Math.hypot(u - t * vx, v - t * vy)
}

function findFallbackBoneIndex(
  mesh: Mesh, index: number, vx: number, vy: number, bones?: readonly Bone[], locked?: ReadonlySet<string>,
): number {
  const fallback = locked
    ? mesh.bone_ids.findIndex((id,k) => k !== index && !locked.has(id))
    : index === 0 ? 1 : 0
  if (fallback < 0) return -1
  if (bones && bones.length) {
    const byId = new Map(bones.map(b => [b.id, b]))
    const cur = byId.get(mesh.bone_ids[index])
    if (cur?.parent && !locked?.has(cur.parent)) {
      const pi = mesh.bone_ids.indexOf(cur.parent)
      if (pi >= 0 && pi !== index) return pi
    }
    let best = fallback
    let bestDist = Infinity
    for (let k = 0; k < mesh.bone_ids.length; k++) {
      if (k === index || locked?.has(mesh.bone_ids[k])) continue
      const b = byId.get(mesh.bone_ids[k])
      if (!b) continue
      const d = boneSegmentDist(vx, vy, b)
      if (d < bestDist) { bestDist = d; best = k }
    }
    return best
  }
  return fallback
}

export type PaintMode = 'add' | 'sub' | 'smooth'

/** Mutates the packed mesh buffers. Brush position, radius and optional posed positions are canvas pixels. */
export function paintVertexWeights(part: Pick<RigPart,"mesh"|"locked">, boneId: string, canvasX: number, canvasY: number,
  brushRadius: number, strength: number, mode: PaintMode,
  deformedVerts?: ArrayLike<number>, bones?: readonly Bone[]): void {
  if (part.locked || !boneId || brushRadius <= 0 || strength <= 0 ||
      ![canvasX, canvasY, brushRadius, strength].every(Number.isFinite)) return
  const mesh = part.mesh, points = deformedVerts ?? mesh.vertices
  if (mesh.locked_bones?.includes(boneId)) return
  const locked = mesh.locked_bones?.length ? new Set(mesh.locked_bones) : undefined
  if (points.length !== mesh.vertices.length) throw new Error('Brush vertex buffer length differs from mesh')
  let index = mesh.bone_ids.indexOf(boneId)
  if (index < 0) {
    if (mode !== 'add') return
    index = mesh.bone_ids.length // Commit a new palette entry only on a real hit.
  }
  const adjacency = mode === 'smooth' ? neighbors(mesh) : undefined
  const before = adjacency?.map((_, i) => influences(mesh, i).get(index) ?? 0)
  for (let i = 0; i < points.length / 2; ++i) {
    const d = Math.hypot(points[2 * i] - canvasX, points[2 * i + 1] - canvasY)
    if (!Number.isFinite(d) || d >= brushRadius) continue
    const amount = clamp01(strength) * (0.5 + 0.5 * Math.cos(Math.PI * d / brushRadius))
    const row = influences(mesh, i), old = row.get(index) ?? 0
    let target = old + (mode === 'sub' ? -amount : amount)
    if (adjacency && before) {
      let total = 0
      for (const n of adjacency[i]) total += before[n]
      target = adjacency[i].size ? old + amount * (total / adjacency[i].size - old) : old
    }
    const fixed: Influence[] | undefined = locked ? [] : undefined
    let reserved = 0
    if (locked && fixed) for (const [k,w] of row) {
      if (!locked.has(mesh.bone_ids[k])) continue
      fixed.push([k,w])
      reserved += w
      row.delete(k)
    }
    const budget = 1-reserved
    if (budget <= Number.EPSILON || fixed?.length === 4) continue
    target = Math.min(budget, clamp01(target))
    if (Math.abs(target - old) <= Number.EPSILON) continue
    row.delete(index)
    if (!row.size) {
      if (mesh.bone_ids.length <= 1) continue
      const fb = findFallbackBoneIndex(mesh, index, mesh.vertices[2 * i], mesh.vertices[2 * i + 1], bones, locked)
      if (fb < 0) continue
      row.set(fb, 1)
    }
    const others = [...row.entries()]
    if (others.length === 4 - (fixed?.length ?? 0)) {
      // Reserve one slot for an explicit add. Truncating after normalization
      // would discard a weak first dab on every pass. Avoid displacing a
      // strong binding with a brush fringe (<0.1%) or incidental smoothing.
      others.sort((a, b) => b[1] - a[1])
      if (target < .001 || (mode === 'smooth' && target <= others.at(-1)![1] * (1 - target/budget))) continue
      others.pop()
    }
    const total = others.reduce((s, entry) => s + entry[1], 0)
    if (total > 0) {
      for (const entry of others) entry[1] *= (budget - target) / total
    }
    if (index === mesh.bone_ids.length) mesh.bone_ids.push(boneId)
    if (fixed) writeLockedRow(mesh, i, fixed, [...others, [index, target]])
    else writeWeights(mesh, i, [...others, [index, target]], index)
  }
}

/** Smooth interpolated stroke along a drag segment so rapid mouse moves never skip vertices. */
export function paintWeightStroke(
  part: Pick<RigPart,"mesh"|"locked">, boneId: string, x0: number, y0: number, x1: number, y1: number,
  brushRadius: number, strength: number, mode: PaintMode,
  deformedVerts?: ArrayLike<number>, bones?: readonly Bone[],
): void {
  const dist = Math.hypot(x1 - x0, y1 - y0)
  const spacing = Math.max(4, brushRadius * 0.25)
  const steps = Math.max(1, Math.min(24, Math.ceil(dist / spacing)))
  const stepStrength = steps > 1 ? Math.min(1, strength / Math.sqrt(steps)) : strength
  for (let s = 1; s <= steps; s++) {
    const t = s / steps
    paintVertexWeights(
      part, boneId, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t,
      brushRadius, stepStrength, mode, deformedVerts, bones,
    )
  }
}

/** Rebuild just the part's existing palette with mesh_builder.skin's capsule scores. */
export function recomputeWeightsForPart(part: EffectivePart, bones: readonly Bone[]) {
  if (part.locked) return
  const mesh = part.mesh, byId = new Map(bones.map(b => [b.id, b]))
  const locked = mesh.locked_bones?.length ? new Set(mesh.locked_bones) : undefined
  const binding = mesh.bone_ids.map(id => {
    const b = byId.get(id)
    if (!b) throw new Error('Missing bone: ' + id)
    if (part.slotMesh && (part.id === 'arm_L' || part.id === 'arm_R') && id === 'Arm_' + part.id.slice(-1)) {
      const [x, y, w, h] = part.bounds
      return { ...b, head: part.pivot, tail: [x + w / 2, y + h * .90] as Vec2, radius: Math.max(1, .32 * w) }
    }
    return b
  })
  const head = mesh.bone_ids.indexOf('Head')
  const root = mesh.bone_ids.indexOf('Root'), neck = mesh.bone_ids.indexOf('Neck')
  const hip = byId.get('Hip')
  const waist = mesh.bone_ids.indexOf('Waist')
  const bustIndices = ['Bust_L', 'Bust_R'].map(id => mesh.bone_ids.indexOf(id)).filter(i => i >= 0)
  const hasBustWindow = part.id === 'body_torso' && neck >= 0 && waist >= 0 && mesh.bone_ids.includes('Chest')
  const neckY = binding[neck]?.head[1] ?? 0
  const waistY = binding[waist]?.head[1] ?? 0
  const bustTop = neckY + .24 * (waistY - neckY)
  const bustBottom = waistY - .14 * (waistY - neckY)
  const [, by, , rawBh] = part.bounds
  const bh = Math.max(1, rawBh)
  for (let i = 0; i < mesh.vertices.length / 2; ++i) {
    const x = mesh.vertices[2 * i], y = mesh.vertices[2 * i + 1]
    const scores: Influence[] = binding.map((bone, index) => {
      const dist = boneSegmentDist(x, y, bone)
      return [index, 1 / ((dist / bone.radius) ** bone.falloff + 0.02)]
    })
    if (part.id === 'body_torso') {
      if (root >= 0 && hip && mesh.bone_ids.includes('Hip')) {
        const start = hip.head[1] + .28 * Math.max(1, binding[root].tail[1] - hip.head[1])
        const fade = clamp01((y - start) / Math.max(1, binding[root].head[1] - start))
        scores[root][1] += 24 * fade ** 2 * (scores.reduce((sum, [, w]) => sum + w, 0) - scores[root][1])
      }
      if (neck >= 0) {
        const fade = clamp01((binding[neck].head[1] + 28 - y) / 90)
        scores[neck][1] += 14 * fade ** 2 * (scores.reduce((sum, [, w]) => sum + w, 0) - scores[neck][1])
      }
      if (hasBustWindow) {
        const envelope = clamp01((y - bustTop) / 55) * clamp01((bustBottom - y) / 55)
        for (const index of bustIndices) scores[index][1] *= envelope
      }
    } else if (part.id === 'back_hair' && head >= 0) {
      const depth = y - binding[head].head[1] - 40
      const fade = clamp01(1 - depth / Math.max(1, 0.22 * bh))
      const otherScores = scores.reduce((s, [id, w]) => s + (id === head ? 0 : w), 0)
      scores[head][1] += 10 * fade * fade * otherScores
    } else if (part.id === 'hair_bangs' && head >= 0) {
      const fade = clamp01(1 - (y - (by + 0.36 * bh)) / (0.28 * bh))
      const otherScores = scores.reduce((s, [id, w]) => s + (id === head ? 0 : w), 0)
      scores[head][1] += 14 * fade * fade * otherScores
    } else if ((part.id === 'hair_side_L' || part.id === 'hair_side_R') && head >= 0) {
      const fade = clamp01(1 - (y - (by + 0.22 * bh)) / (0.24 * bh))
      const otherScores = scores.reduce((s, [id, w]) => s + (id === head ? 0 : w), 0)
      scores[head][1] += 12 * fade * fade * otherScores
    } else if (part.id === 'apron_front' && scores.length > 1) {
      const fade = clamp01(1 - (y - (by + 0.18 * bh)) / (0.22 * bh))
      const otherScores = scores.reduce((s, [id, w]) => s + (id === 0 ? 0 : w), 0)
      scores[0][1] += 12 * fade * fade * otherScores
    }
    if (locked) {
      const fixed = [...influences(mesh,i)].filter(([k]) => locked.has(mesh.bone_ids[k]))
      writeLockedRow(mesh, i, fixed, scores.filter(([k]) => !locked.has(mesh.bone_ids[k])))
    } else writeWeights(mesh, i, scores)
  }
}

/** Move one rest endpoint. With a pose, the requested location is in posed canvas space. */
export function dragBoneHandle(rig: MeshRig, id: string, handle: 'head' | 'tail', canvasX: number,
  canvasY: number, recompute = false, pose?: Pose): boolean {
  const bone = rig.bones.find(b => b.id === id)
  if (!bone || !Number.isFinite(canvasX) || !Number.isFinite(canvasY)) return false
  let x = canvasX, y = canvasY
  if (pose) {
    const world = solveFK(rig, pose.bones)
    const m = world.get(handle === 'tail' ? id : bone.parent ?? '') ?? identity
    // FK is rigid, so the inverse rotation is the transpose.
    const u = x - m.tx, v = y - m.ty
    x = m.a * u + m.b * v
    y = m.c * u + m.d * v
    if (handle === 'head') {
      x -= pose.bones[id]?.dx ?? 0
      y -= pose.bones[id]?.dy ?? 0
    }
  }
  bone[handle] = [x, y]
  if (recompute) {
    for (const part of resolveActiveParts(rig)) {
      if (!part.locked && part.mesh.bone_ids.includes(id)) recomputeWeightsForPart(part, rig.bones)
    }
  }
  return true
}

/** Extend a terminal chain, or create a separate chain for a branch. Existing paint stays intact. */
export function addChildPendulumBone(rig: MeshRig, parentBoneId: string): Bone {
  const parent = rig.bones.find(b => b.id === parentBoneId)
  if (!parent) throw new Error('Missing parent bone: ' + parentBoneId)
  let n = 1
  while (rig.bones.some(b => b.id === 'Custom_' + n) || rig.physics_chains.some(c => c.id === 'custom_' + n)) ++n
  const source = rig.physics_chains.find(c => c.id === parent.chain_id)
  let chain = source
  if (!chain || chain.bone_ids.at(-1) !== parent.id) {
    chain = {
      stiffness: 35, damping: 4, reaction: 1, max_angle_deg: 20,
      gravity_bias: 0.15, wind_scale: 1, ...source, id: 'custom_' + n,
      label: parent.id + ' pendulum', bone_ids: [],
    }
    rig.physics_chains.push(chain)
  }
  const [x, y] = parent.tail
  const vx = x - parent.head[0], vy = y - parent.head[1]
  const bone: Bone = {
    ...parent, id: 'Custom_' + n, parent: parent.id, chain_id: chain.id,
    chain_index: chain.bone_ids.length, custom: true, head: [x, y],
    tail: [x + vx * 0.75, y + (vx || vy ? vy * 0.75 : Math.max(1, parent.radius))],
    role: parent.role === 'cloth_chain' || parent.role === 'earring' ? parent.role : 'hair_chain',
  }
  rig.bones.push(bone)
  chain.bone_ids.push(bone.id)
  for (const part of resolveActiveParts(rig)) {
    if (!part.locked && part.mesh.deform_mode === 'lbs' && part.mesh.bone_ids.includes(parent.id)) {
      part.mesh.bone_ids.push(bone.id)
    }
  }
  return bone
}

/** Remove one custom link, reparent its children and transfer its influence to its surviving parent. */
export function deleteCustomBone(rig: MeshRig, boneId: string): boolean {
  const i = rig.bones.findIndex(b => b.id === boneId && b.custom)
  if (i < 0 || rig.bones.length === 1) return false
  const [bone] = rig.bones.splice(i, 1)
  for (const child of rig.bones) if (child.parent === boneId) child.parent = bone.parent
  for (const chain of rig.physics_chains) {
    const index = chain.bone_ids.indexOf(boneId)
    if (index < 0) continue
    chain.bone_ids.splice(index, 1)
    chain.bone_ids.forEach((id, j) => {
      const link = rig.bones.find(b => b.id === id)
      if (link) link.chain_index = j
    })
  }
  rig.physics_chains = rig.physics_chains.filter(c => c.bone_ids.length)
  const meshes = new Set(rig.parts.map(part => part.mesh))
  for (const group of rig.slot_groups ?? []) for (const option of group.options)
    for (const ov of Object.values(option.parts)) if (ov.mesh) meshes.add(ov.mesh)
  for (const mesh of meshes) {
    if (mesh.locked_bones?.includes(boneId)) {
      mesh.locked_bones = mesh.locked_bones.filter(id => id !== boneId)
      if (!mesh.locked_bones.length) delete mesh.locked_bones
    }
    const index = mesh.bone_ids.indexOf(boneId)
    if (index < 0) continue
    mesh.bone_ids.splice(index, 1)
    const used = mesh.skin_indices.some((k, j) => k === index && mesh.skin_weights[j] > 0)
    const parent = bone.parent || rig.bones[0].id
    let fallback = mesh.bone_ids.indexOf(parent)
    if (fallback < 0 && (used || !mesh.bone_ids.length)) fallback = mesh.bone_ids.push(parent) - 1
    if (!used) {
      // Undoing an unpainted addition must preserve the original JSON weights bit for bit.
      mesh.skin_indices = mesh.skin_indices.map(k => k === index ? 0 : k > index ? k - 1 : k)
      continue
    }
    for (let vertex = 0; vertex < mesh.vertices.length / 2; ++vertex) {
      const row = new Map<number, number>()
      for (const [old, w] of influences(mesh, vertex)) {
        const key = old === index ? fallback : old > index ? old - 1 : old
        row.set(key, (row.get(key) ?? 0) + w)
      }
      writeWeights(mesh, vertex, [...row])
    }
  }
  return true
}
