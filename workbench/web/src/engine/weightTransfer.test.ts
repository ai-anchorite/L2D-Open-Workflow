import { describe, expect, it } from 'vitest'
import { smoothTopology, transferWeights } from './weightTransfer'
import type { Mesh } from './types'

function sample(vertices: number[], triangles: number[], rows: number[][]): Mesh {
  const skin_indices: number[] = [], skin_weights: number[] = []
  for (const row of rows) {
    for (let i = 0; i < 8; i += 2) {
      skin_indices.push(row[i] ?? 0)
      skin_weights.push(row[i + 1] ?? 0)
    }
  }
  return { vertices, triangles, uvs: vertices.map(v => v / 10), skin_indices, skin_weights,
    deform_mode: 'lbs', bone_ids: ['A','B','C','D','E','F'] }
}
const geometry = (vertices: number[]) => ({ vertices, triangles: [0, 1, 2], uvs: vertices.map(v => v / 20) })

function row(mesh: Mesh, v: number) {
  const weights = mesh.skin_weights.slice(4*v, 4*v+4)
  expect(weights.length).toBe(4)
  expect(weights.every(w => w >= 0 && w <= 1)).toBe(true)
  expect(weights.reduce((s, w) => s+w, 0)).toBeCloseTo(1, 12)
  const result = new Map<number, number>()
  weights.forEach((weight, j) => {
    if (weight) result.set(mesh.skin_indices[v*4+j], weight)
  })
  expect(result.size).toBe(weights.filter(Boolean).length)
  return result
}

describe('weight transfer in rest canvas coordinates', () => {
  it('copies existing rows exactly after vertex reordering and blends by bone id inside a reversed face', () => {
    const old = sample([0,0, 10,0, 0,10], [0,2,1], [[1,.2,0,.8], [0,.1,1,.9], [2,1]])
    const before = structuredClone(old)
    const geo = geometry([0,10, 0,0, 3,2])
    const result = transferWeights(old, geo)
    expect(result.vertices).toEqual(geo.vertices)
    expect(result.uvs).toEqual(geo.uvs)
    expect(result.triangles).toEqual(geo.triangles)
    expect(result.bone_ids).toEqual(old.bone_ids)
    expect(result.skin_indices.slice(4,8)).toEqual(old.skin_indices.slice(0,4))
    expect(result.skin_weights.slice(4,8)).toEqual(old.skin_weights.slice(0,4))
    expect(row(result, 2).get(0)).toBeCloseTo(.43)
    expect(row(result, 2).get(1)).toBeCloseTo(.37)
    expect(row(result, 2).get(2)).toBeCloseTo(.2)
    result.skin_indices[0] = 4
    result.skin_weights[0] = 0
    result.bone_ids[0] = 'changed'
    result.vertices[0] = 99
    expect(old).toEqual(before)
    expect(geo.vertices[0]).toBe(0)
  })

  it('projects outside points to the closest edge or endpoint even on a collapsed face', () => {
    const old = sample([0,0, 10,0, 0,10], [0,1,2], [[0,1], [1,1], [2,1]])
    const result = transferWeights(old, geometry([4,-1, 9,9, -3,-2]))
    expect(row(result, 0).get(1)).toBeCloseTo(.4)
    expect(row(result, 1)).toEqual(new Map([[1,.5],[2,.5]]))
    expect(row(result, 2).get(0)).toBe(1)
    old.vertices[5] = 0
    expect(row(transferWeights(old, geometry([4,-1, 9,9, -3,-2])), 0).get(1)).toBeCloseTo(.4)
  })

  it('keeps coincident old vertices on their respective UV seams', () => {
    const old = sample([0,0, 10,0, 0,10, 0,0], [0,1,2, 3,2,1], [[0,1], [1,1], [2,1], [3,1]])
    old.uvs[6] = .8
    const geo = { ...old, uvs: [.8,0, 1,0, 0,1, 0,0] }
    const result = transferWeights(old, geo)
    expect(row(result, 0).get(3)).toBe(1)
    expect(row(result, 3).get(0)).toBe(1)
  })

  it('merges duplicate influences before selecting and normalizing the strongest four', () => {
    const old = sample([0,0, 3,0, 0,3], [0,1,2], [[0,.8,5,.2], [1,.6,2,.3,5,.1], [3,.4,4,.4,5,.2]])
    const middle = row(transferWeights(old, geometry([1,1, 3,0, 0,3])), 0)
    expect([...middle.keys()]).toEqual([0,1,5,3])
    expect(middle.get(5)).toBeCloseTo(.5/2.3)
  })

  it('finds the nearest surface across disjoint spatial partitions', () => {
    const vertices: number[] = [], triangles: number[] = [], rows: number[][] = []
    for (let i = 0; i < 32; i++) {
      vertices.push(i*10,0, i*10+4,0, i*10,4)
      triangles.push(3*i,3*i+1,3*i+2)
      rows.push([0,1],[1,1],[2,1])
    }
    const result = transferWeights(sample(vertices, triangles, rows), geometry([311,1, 2,-10, 158,0]))
    expect(row(result, 0).get(0)).toBeCloseTo(.5)
    expect(row(result, 1).get(1)).toBeCloseTo(.5)
    expect(row(result, 2).get(0)).toBe(1)
  })

  it('binds a detached one-pixel speck at its center, without collapsing larger or attached islands', () => {
    const old = sample([-5,0, -5,10, -10,5, 5,0, 5,10, 10,5], [0,1,2, 3,4,5],
      [[0,1],[0,1],[0,1], [1,1],[1,1],[1,1]])
    const geo = {
      vertices: [-.4,4, .6,4, .6,5, -.4,5, -3,6, 3,6, 3,7, -5,0, -4,1, -5,1],
      triangles: [0,1,2, 0,2,3, 4,5,6, 7,8,9], uvs: Array(20).fill(0),
    }
    const result = transferWeights(old, geo)
    for (const i of [0,1,2,3]) expect(row(result, i).get(1)).toBe(1)
    expect(row(result, 4).get(0)).toBe(1)
    expect(row(result, 5).get(1)).toBe(1)
    expect(row(result, 7).get(0)).toBe(1)
    const remote = transferWeights(old, geometry([-4,110, 6,110, -4,118]))
    for (const i of [0,1,2]) expect(row(remote, i).get(1)).toBe(1)
  })

  it('keeps per-vertex interpolation when a tiny island crosses the source surface', () => {
    const old = sample([0,-5, .2,-5, 0,5], [0,1,2], [[0,1],[0,1],[1,1]])
    const result = transferWeights(old, geometry([-1,-2, 1,-2, 1,2]))
    expect(row(result, 0).get(1)).toBeLessThan(.4)
    expect(row(result, 2).get(1)).toBeGreaterThan(.6)
  })

  it('does not let a fourth/fifth rank swap cause a hard weight jump across a narrow edge', () => {
    const old = sample([0,0, 10,0, 0,10], [0,1,2],
      [[0,.45,1,.44,2,.04,3,.07], [0,.45,1,.44,2,.04,4,.07], [0,1]])
    const result = transferWeights(old, geometry([4.99,0, 5.01,0, 0,0]))
    expect(row(result, 0).get(3)).toBeLessThan(.001)
    expect(row(result, 1).get(4)).toBeLessThan(.001)
    expect(row(result, 2).get(3)).toBe(.07)
    const tied = sample([0,0, 10,0, 0,10], [0,1,2],
      [[0,.4,1,.4,2,.2], [3,.4,4,.4,2,.2], [0,1]])
    const middle = row(transferWeights(tied, geometry([5,0, 0,0, 0,10])), 0)
    expect([...middle.values()]).toEqual([.25,.25,.25,.25])
  })

  it('shares a midpoint sample only across a short edge switching the last bone, never across retained anchors', () => {
    const old = sample([0,0, 10,0, 0,100], [0,1,2],
      [[0,.35,1,.25,2,.2,3,.2], [0,.35,1,.25,2,.2,4,.2], [0,1]])
    const narrow = transferWeights(old, geometry([4.8,0, 5.2,0, 0,100]))
    expect(row(narrow, 0)).toEqual(row(narrow, 1))
    expect(row(narrow, 0).get(3)).toBeCloseTo(.1/.9)
    expect(row(narrow, 2).get(0)).toBe(1)
    const retained = transferWeights(old, geometry([0,0, 5.2,0, 0,100]))
    expect(row(retained, 0)).toEqual(row(old, 0))
    expect(row(retained, 1).has(4)).toBe(true)
    const wide = transferWeights(old, geometry([4.8,0, 5.2,0, 5,1]))
    expect(row(wide, 0).has(3)).toBe(true)
    expect(row(wide, 1).has(4)).toBe(true)
  })
})

describe('topological smoothing', () => {
  it('uses edge lengths, respects hard bindings and keeps coincident islands separate', () => {
    const mesh = sample([0,0, 1,0, 0,2, 0,0, 1,0, 0,2], [0,1,2, 3,4,5],
      [[0,.5,1,.5], [0,1], [1,1], [2,.5,3,.5], [2,1], [3,1]])
    const before = structuredClone(mesh)
    const result = smoothTopology(mesh, .5, 1)
    expect(row(result, 0).get(0)).toBeCloseTo(.5*.5 + .5*2/3)
    expect(row(result, 1).get(0)).toBe(1)
    expect(row(result, 2).get(1)).toBe(1)
    expect([...row(result, 3).keys()]).toEqual([2,3])
    expect(smoothTopology(mesh, .5, 2)).toEqual(smoothTopology(result, .5, 1))
    expect(mesh).toEqual(before)
    expect(smoothTopology(mesh, 0, 3)).toEqual(mesh)
    expect(smoothTopology(mesh, 1, 0)).toEqual(mesh)
  })
  it('uses a snapshot for each pass and does not rewrite isolated vertices', () => {
    const mesh = sample([0,0, 2,0, 1,2, 5,0], [0,1,2],
      [[0,.8,1,.2], [0,.2,1,.8], [2,1], [2,.3,0,.7]])
    const result = smoothTopology(mesh, .6, 3)
    expect(row(result, 0).get(0)).toBeCloseTo(row(result, 1).get(1)!, 12)
    expect(result.skin_weights.slice(12)).toEqual(mesh.skin_weights.slice(12))
  })
})
