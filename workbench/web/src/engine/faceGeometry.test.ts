import { describe, expect, it } from 'vitest'
import type { Mesh, RigPart } from './types'
import { refineFacePart } from './faceGeometry'

function quad(id = 'eye_L_sclera'): RigPart {
  return {
    id,
    mesh: {
      deform_mode: 'face_cage', vertices: [10,20, 130,20, 130,80, 10,80],
      uvs: [0,0, 1,0, 1,1, 0,1], triangles: [0,1,2, 0,2,3],
      bone_ids: ['a','b','c','d'], skin_indices: [0,0,0,0, 1,0,0,0, 2,0,0,0, 3,0,0,0],
      skin_weights: [1,0,0,0, 1,0,0,0, 1,0,0,0, 1,0,0,0],
    },
  } as RigPart
}

function signedArea(mesh: Mesh, buffer: number[]) {
  let sum = 0
  for (let i=0; i<mesh.triangles.length; i+=3) {
    const [a,b,c] = mesh.triangles.slice(i,i+3).map(k => 2*k)
    const area = (buffer[b]-buffer[a])*(buffer[c+1]-buffer[a+1])
      - (buffer[b+1]-buffer[a+1])*(buffer[c]-buffer[a])
    if (!(area > 0)) throw Error('flipped or collapsed triangle')
    sum += area/2
  }
  return sum
}

describe('face cage refinement', () => {
  it.each([
    ['eye_R_iris',12,6], ['eye_L_sclera',12,6], ['eye_L_lashes',12,6],
    ['mouth',16,8], ['face_base',20,20],
  ] as const)('refines %s once with shared edges and exact corner indices', (id,nx,ny) => {
    const part = quad(id), original = structuredClone(part)
    const refined = refineFacePart(part), { mesh } = refined
    expect(part).toEqual(original)
    expect(mesh.vertices.length/2).toBe((nx+1)*(ny+1))
    expect(mesh.triangles.length/3).toBe(nx*ny*2)
    expect(mesh.vertices.slice(0,8)).toEqual(original.mesh.vertices)
    expect(mesh.uvs.slice(0,8)).toEqual(original.mesh.uvs)
    expect(signedArea(mesh,mesh.vertices)).toBeCloseTo(7200)
    expect(signedArea(mesh,mesh.uvs)).toBeCloseTo(1)
    const edges = new Set<string>()
    for (let i=0; i<mesh.triangles.length; i+=3) {
      const [a,b,c] = mesh.triangles.slice(i,i+3)
      expect(new Set([a,b,c].map(k => mesh.vertices[2*k])).size).toBe(2)
      expect(new Set([a,b,c].map(k => mesh.vertices[2*k+1])).size).toBe(2)
      for (const [x,y] of [[a,b],[b,c],[c,a]]) {
        if (!edges.delete(y+':'+x)) edges.add(x+':'+y)
      }
    }
    expect(edges.size).toBe(2*(nx+ny))
    expect(refineFacePart(refined)).toBe(refined)
  })

  it('keeps column alignment when the author used the opposite quad diagonal', () => {
    const part = quad()
    part.mesh.triangles = [1,2,3, 1,3,0]
    part.mesh.uvs = [.13,.21,.97,.21,.97,.82,.13,.82]
    part.mesh.vertices = [10.1,20.6,129.9,20.6,129.9,79.4,10.1,79.4]
    const { mesh } = refineFacePart(part)
    const chain = mesh.triangles
    for (const field of ['vertices','uvs'] as const) {
      const p = mesh[field]
      for (let i=0; i<chain.length; i+=3)
        expect(new Set(chain.slice(i,i+3).map(k => p[2*k])).size).toBe(2)
      expect(signedArea(mesh,p)).toBeCloseTo(signedArea(part.mesh,part.mesh[field]))
    }
    const center = mesh.vertices.findIndex((x,i) =>
      i%2===0 && Math.abs(x-70)<1e-9 && Math.abs(mesh.vertices[i+1]-50)<1e-9)/2
    expect(center).toBeGreaterThan(0)
    expect(mesh.skin_indices.slice(center*4,center*4+2)).toEqual([1,3])
  })

  it('preserves the authored diagonal on nonrectangular or non-affine quads', () => {
    for (const channel of ['vertices','uvs'] as const) {
      const part = quad()
      part.mesh[channel][2] *= .8
      const { mesh } = refineFacePart(part)
      expect(signedArea(mesh,mesh.vertices)).toBeCloseTo(signedArea(part.mesh,part.mesh.vertices))
      expect(signedArea(mesh,mesh.uvs)).toBeCloseTo(signedArea(part.mesh,part.mesh.uvs))
      // No triangle may bridge the two original faces, which have different maps.
      for (let i=0; i<mesh.triangles.length; i+=3) {
        const sides = mesh.triangles.slice(i,i+3).map(k =>
          (mesh.vertices[2*k]-10)/120 - (mesh.vertices[2*k+1]-20)/60)
        expect(Math.min(...sides) >= -1e-9 || Math.max(...sides) <= 1e-9).toBe(true)
      }
    }
  })

  it('interpolates an arbitrary sparse UV chart without filling absent faces', () => {
    const part = quad()
    part.mesh.triangles = [0,1,2]
    part.mesh.uvs = [.1,.2, .84,.41, .77,.93, .3,.83]
    const { mesh } = refineFacePart(part)
    expect(signedArea(mesh,mesh.vertices)).toBeCloseTo(3600)
    expect(signedArea(mesh,mesh.uvs)).toBeCloseTo(signedArea(part.mesh,part.mesh.uvs))
    for (let k=4; k<mesh.vertices.length/2; ++k) {
      const weights = [0,0,0,0]
      for (let i=4*k; i<4*k+4; ++i) weights[mesh.skin_indices[i]] += mesh.skin_weights[i]
      expect(weights[3]).toBe(0)
      expect(mesh.vertices[2*k]).toBeCloseTo(130-120*weights[0])
      expect(mesh.uvs[2*k+1]).toBeCloseTo(.2*weights[0]+.41*weights[1]+.93*weights[2])
    }
  })

  it('retains four normalized influences after blending more than four bones', () => {
    const part = quad('mouth')
    part.mesh.bone_ids.push('e','f','g','h')
    part.mesh.skin_indices = [0,1,2,3, 0,1,2,3, 4,5,6,7, 4,5,6,7]
    part.mesh.skin_weights = Array(4).fill([.4,.3,.2,.1]).flat()
    const { mesh } = refineFacePart(part)
    for (let k=4; k<mesh.vertices.length/2; ++k) {
      const row = mesh.skin_weights.slice(4*k,4*k+4)
      expect(row.reduce((s,w) => s+w,0)).toBe(1)
      expect(row.every(w => w > 0)).toBe(true)
    }
    const mid = mesh.vertices.findIndex((v,i) => i%2===0 && v===70 && mesh.vertices[i+1]===50)/2
    expect(mesh.skin_indices.slice(4*mid,4*mid+4)).toEqual([0,4,1,5])
  })

  it('does not replace the geometry of a skinned part', () => {
    const part = quad()
    part.mesh.deform_mode = 'lbs'
    expect(refineFacePart(part)).toBe(part)
  })
})
