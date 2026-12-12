import { describe, expect, it } from 'vitest'
import { paintVertexWeights, paintWeightStroke } from './skinning'
import type { Mesh } from './types'

function triangle() {
  const mesh: Mesh = {
    vertices: [0, 0, 10, 0, 0, 10], uvs: [0, 0, 1, 0, 0, 1], triangles: [0, 1, 2],
    bone_ids: ['a', 'b', 'c', 'd'],
    skin_indices: [0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3],
    skin_weights: [.4, .3, .2, .1, .25, .25, .25, .25, .25, .25, .25, .25],
    deform_mode: 'lbs',
  }
  return { mesh, locked: false }
}

function weights(mesh: Mesh, vertex: number) {
  const offset = 4 * vertex
  const row = mesh.skin_weights.slice(offset, offset + 4)
  expect(row.every(w => w >= 0 && w <= 1)).toBe(true)
  expect(row.reduce((sum, w) => sum + w, 0)).toBe(1)
  const result = new Map<string, number>()
  row.forEach((w, i) => {
    if (w > 0) result.set(mesh.bone_ids[mesh.skin_indices[offset + i]], w)
  })
  return result
}

describe('shared portrait and action weight brush', () => {
  it('reserves the selected influence even on a weak first stroke and redistributes only the remaining weight', () => {
    const part = triangle()
    paintWeightStroke(part, 'e', 0, 0, 0, 0, 2, .01, 'add')
    const first = weights(part.mesh, 0)
    expect(first.get('e')).toBeCloseTo(.01, 12)
    expect(first.has('d')).toBe(false)
    expect(first.get('a')).toBeCloseTo(.44)
    expect(first.get('b')).toBeCloseTo(.33)
    expect(first.get('c')).toBeCloseTo(.22)
    paintVertexWeights(part, 'e', 0, 0, 2, .01, 'add')
    expect(weights(part.mesh, 0).get('e')).toBeCloseTo(.02, 12)
    paintVertexWeights(part, 'e', 0, 0, 2, .02, 'sub')
    expect(weights(part.mesh, 0).get('e') ?? 0).toBeCloseTo(0, 12)
    expect(part.mesh.bone_ids).toEqual(['a', 'b', 'c', 'd', 'e'])
  })

  it('never appends a palette entry on a miss, invalid dab, locked part or smoothing an absent bone', () => {
    const part = triangle(), original = structuredClone(part.mesh)
    paintVertexWeights(part, 'e', 30, 30, 5, 1, 'add')
    paintVertexWeights(part, 'e', NaN, 0, 5, 1, 'add')
    paintVertexWeights(part, 'e', 0, 0, 5, NaN, 'add')
    paintVertexWeights(part, 'e', 0, 0, 5, 1, 'sub')
    paintVertexWeights(part, 'e', 0, 0, 5, 1, 'smooth')
    part.locked = true
    paintVertexWeights(part, 'e', 0, 0, 5, 1, 'add')
    expect(part.mesh).toEqual(original)
  })

  it('avoids replacing a strong influence with a negligible brush fringe or weak smoothing', () => {
    const part = triangle()
    part.mesh.bone_ids.push('e')
    part.mesh.skin_indices[3] = 4
    const original = structuredClone(part.mesh)
    paintVertexWeights(part, 'e', 10.999, 0, 1, .35, 'add')
    paintVertexWeights(part, 'e', 10, 0, 1, .5, 'smooth')
    expect(part.mesh).toEqual(original)
    paintVertexWeights(part, 'e', 10, 0, 1, .1, 'add')
    expect(weights(part.mesh, 1).get('e')).toBeCloseTo(.1, 12)
  })

  it('smooths from a snapshot and leaves fully bound single-bone meshes valid on subtract', () => {
    const part = triangle()
    part.mesh.bone_ids = ['a']
    part.mesh.skin_indices.fill(0)
    part.mesh.skin_weights = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]
    paintVertexWeights(part, 'a', 0, 0, 1, 1, 'sub')
    expect(weights(part.mesh, 0).get('a')).toBe(1)
    paintVertexWeights(part, 'b', 0, 0, 1, 1, 'add')
    paintVertexWeights(part, 'b', 0, 0, 20, 1, 'smooth')
    expect(weights(part.mesh, 0).get('a')).toBe(1)
    for (const i of [1, 2]) expect(weights(part.mesh, i).get('b')).toBeCloseTo(.25)
  })
})
