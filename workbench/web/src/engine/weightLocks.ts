import type { Mesh } from './types'

type Influence = [index: number, weight: number]

// Locked values get slots before any ranking. Put the rounding residual on
// the last free influence, regardless of how small a protected weight is.
export function writeLockedRow(mesh: Mesh, vertex: number, fixed: Influence[], free: Influence[]) {
  const reserved = fixed.reduce((sum, [,w]) => sum + w, 0)
  const ranked = free.filter(([,w]) => w > 0).sort((a,b) => b[1]-a[1]).slice(0,4-fixed.length)
  const sum = ranked.reduce((s,[,w]) => s+w, 0)
  if (!fixed.length && !sum) throw Error('该顶点缺少可用的未锁定骨骼')
  const count = fixed.length + (reserved < 1 ? ranked.length : 0)
  let prefix = 0
  for (let j=0; j<4; ++j) {
    const i = 4*vertex+j
    const entry = j < fixed.length ? fixed[j] : ranked[j-fixed.length]
    mesh.skin_indices[i] = j < count ? entry[0] : 0
    let w = 0
    if (j < fixed.length) w = entry[1]
    else if (j < count) w = Math.min(1-prefix, (1-reserved)*entry[1]/sum)
    // Some legacy files contain rounded, fully locked rows.
    if (j === count-1 && (j >= fixed.length || prefix+w !== 1)) w = 1-prefix
    mesh.skin_weights[i] = w
    prefix += w
  }
}

function readRow(mesh: Mesh, offset: number) {
  const weights = new Map<string, number>()
  for (let k=offset; k<offset+4; ++k) {
    const id = mesh.bone_ids[mesh.skin_indices[k]], w = mesh.skin_weights[k]
    if (w > 0) weights.set(id, (weights.get(id) ?? 0) + w)
  }
  return weights
}

/** Both meshes must already use the same vertex positions in the same order.
 * A lock is by bone id, including vertices where its original weight was zero. */
export function preserveLockedWeights(reference: Mesh, candidate: Mesh, lockedIds: readonly string[]): Mesh {
  if (!lockedIds.length) return candidate
  const n = candidate.vertices.length
  if (reference.vertices.length !== n || reference.vertices.some((v,i) => v !== candidate.vertices[i]))
    throw Error('保留锁定权重需要相同的顶点序列，请先迁移参考网格')
  const locked = new Set(lockedIds)
  const result: Mesh = {
    ...candidate, bone_ids: candidate.bone_ids.slice(), locked_bones: [...locked],
    skin_indices: new Array(n*2), skin_weights: new Array(n*2),
  }
  const indices = new Map(result.bone_ids.map((id,i) => [id,i]))
  function index(id: string) {
    if (!indices.has(id)) indices.set(id, result.bone_ids.push(id)-1)
    return indices.get(id)!
  }
  for (const id of reference.bone_ids) if (locked.has(id)) index(id)
  for (let i=0; i<n/2; ++i) {
    const original = readRow(reference, 4*i)
    const fixed: Influence[] = [], free: Influence[] = []
    for (const [id,w] of original) if (locked.has(id)) fixed.push([index(id),w])
    for (const [id,w] of readRow(candidate,4*i)) if (!locked.has(id)) free.push([index(id),w])
    if (!free.length) {
      // All proposed weights may be locked to zero. Use the original free
      // influences for that vertex instead of binding it to an arbitrary bone.
      for (const [id,w] of original) if (!locked.has(id)) free.push([index(id),w])
    }
    writeLockedRow(result, i, fixed, free)
  }
  return result
}
