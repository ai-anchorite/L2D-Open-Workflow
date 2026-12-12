import { describe, expect, it } from 'vitest'
import { deleteCustomBone, paintVertexWeights, paintWeightStroke, recomputeWeightsForPart } from './skinning'
import { preserveLockedWeights } from './weightLocks'
import type { Bone, Mesh, MeshRig, RigPart } from './types'

function triangle(): Mesh {
  return {
    vertices:[0,0, 10,0, 0,10], uvs:[0,0, 1,0, 0,1], triangles:[0,1,2],
    deform_mode:'lbs', bone_ids:['a','b','c','d'],
    skin_indices:[0,1,2,3, 1,2,0,0, 3,0,0,0],
    skin_weights:[.4,.3,.25,.05, .45,.55,0,0, 1,0,0,0],
  }
}

function row(mesh: Mesh, i: number) {
  const out: Record<string, number> = {}
  let sum = 0
  for (let j=i*4; j<i*4+4; ++j) {
    const id = mesh.bone_ids[mesh.skin_indices[j]], w = mesh.skin_weights[j]
    expect(id).toBeDefined()
    expect(w).toBeGreaterThanOrEqual(0)
    if (w) out[id] = w
    sum += w
  }
  expect(sum).toBe(1)
  return out
}

describe('bone weight locks', () => {
  it('remaps bone ids, reserves locked slots before ranking and preserves zero locks', () => {
    const reference = triangle(), candidate = triangle()
    candidate.bone_ids = ['e','c','b','a']
    const originals = structuredClone([reference, candidate])
    const mesh = preserveLockedWeights(reference,candidate,['d','a','d'])
    expect(mesh.locked_bones).toEqual(['d','a'])
    expect(row(mesh,0).d).toBe(.05)
    expect(row(mesh,0).a).toBe(.4)
    expect(row(mesh,0).b).toBeUndefined()
    expect(row(mesh,0).e).toBeCloseTo(.55*.4/.7)
    expect(row(mesh,1).a).toBeUndefined()
    expect(row(mesh,2)).toEqual({d:1})
    expect([reference,candidate]).toEqual(originals)
    expect(preserveLockedWeights(reference,candidate,[])).toBe(candidate)
  })

  it('falls back to the original free influences when the candidate offers only locked bones', () => {
    const reference = triangle()
    const candidate = {...triangle(), bone_ids:['d'], skin_indices:Array(12).fill(0)}
    const mesh = preserveLockedWeights(reference,candidate,['d'])
    expect(row(mesh,1).d).toBeUndefined()
    expect(row(mesh,1).c).toBeCloseTo(.55)
    expect(row(mesh,2)).toEqual({d:1})
    expect(() => preserveLockedWeights(reference,{...candidate,vertices:[1,2]},['a'])).toThrow()
  })

  it('keeps a small locked influence even when adding a fifth bone, and protects hard bindings', () => {
    const mesh = triangle(), part = { mesh, locked:false }
    mesh.locked_bones = ['d']
    const original = structuredClone(mesh)
    paintWeightStroke(part,'d',0,0,10,10,20,.8,'sub')
    expect(mesh).toEqual(original)
    paintVertexWeights(part,'e',0,0,2,.1,'add')
    expect(row(mesh,0).d).toBe(.05)
    expect(row(mesh,0).e).toBeCloseTo(.1)
    expect(row(mesh,0).c).toBeUndefined()
    for (const mode of ['smooth','sub','add'] as const) {
      paintWeightStroke(part,'a',0,0,10,10,20,.8,mode)
      expect(row(mesh,0).d).toBe(.05)
      expect(row(mesh,1).d).toBeUndefined()
      expect(row(mesh,2)).toEqual({d:1})
    }
  })

  it('ignores a locked parent when subtracting and recomputing the unlocked distribution', () => {
    const mesh = triangle()
    mesh.locked_bones = ['a']
    const part = { id:'piece', mesh, locked:false, bounds:[0,0,10,10] } as RigPart
    const bones = mesh.bone_ids.map((id,i) => ({
      id, parent:i ? 'a': null, head:[i*2,0], tail:[i*2,10], radius:1, falloff:2,
    } as Bone))
    paintVertexWeights(part,'d',0,10,1,.2,'sub',undefined,bones)
    expect(row(mesh,2).a).toBeUndefined()
    expect(row(mesh,2).d).toBeCloseTo(.8)
    recomputeWeightsForPart(part,bones)
    expect(row(mesh,0).a).toBe(.4)
    expect(row(mesh,1).a).toBeUndefined()
    expect(row(mesh,2).a).toBeUndefined()
    expect(row(mesh,2).b).toBeGreaterThan(row(mesh,2).d)
  })

  it('removes deleted custom bone locks from inactive slots too', () => {
    const mesh = triangle(), other = triangle()
    mesh.locked_bones = ['d','b']
    other.locked_bones = ['d']
    const rig = {
      bones: [{id:'b'}, {id:'d', custom:true, parent:'b'}], parts:[{mesh}], physics_chains:[],
      slot_groups:[{options:[{parts:{alternate:{mesh:other}}}]}],
    } as unknown as MeshRig
    expect(deleteCustomBone(rig,'d')).toBe(true)
    expect(mesh.locked_bones).toEqual(['b'])
    expect(other.locked_bones).toBeUndefined()
    expect(row(other,2)).toEqual({b:1})
  })
})
