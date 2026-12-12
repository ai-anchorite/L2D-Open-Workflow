import { describe, expect, it } from 'vitest'
import { deformPart, eyeOpenness } from './skinning'
import type { MeshRig, Pose, RigPart } from './types'

const neutral: Pose = {
  bones: {}, yaw: 0, pitch: 0, roll: 0, gazeX: 0, gazeY: 0, eyeOpen: 1,
  mouthOpen: 0, mouthSmile: 0, browY: 0, browAngle: 0,
}

function eyePart(id: string, pivotY: number): RigPart {
  return {
    id, pivot: [30, pivotY], bounds: [20, 30, 20, 20], parallax: [0, 0],
    mesh: { deform_mode: 'face_cage', vertices: [20, 30, 40, 50] },
    clip_to: id.endsWith('_iris') ? 'eye_L_sclera' : '', variants: {},
  } as RigPart
}

describe('independent eyelids', () => {
  it('preserves a zero override and defaults unassigned eyes to the shared blink', () => {
    const pose = { ...neutral, eyeOpen: .7, eyeOpenL: 0 }
    for (const layer of ['sclera', 'iris', 'lashes']) {
      expect(eyeOpenness('eye_L_' + layer, pose)).toBe(0)
      expect(eyeOpenness('eye_R_' + layer, pose)).toBe(.7)
      expect(eyeOpenness('eye_R_' + layer, { ...pose, eyeOpenR: .2 })).toBe(.2)
    }
  })

  it('keeps the iris and lashes aligned with the moving upper edge on just one side', () => {
    const sclera = eyePart('eye_L_sclera', 40)
    const iris = eyePart('eye_L_iris', 42)
    const lashes = eyePart('eye_L_lashes', 31)
    const other = eyePart('eye_R_sclera', 40)
    const rig = { parts: [sclera, iris, lashes, other], anchors: { head_pivot: [30, 40] },
      canvas: [100, 100], motion_params: { face_3d_depth: 1 } } as MeshRig
    const pose = { ...neutral, eyeOpenL: .5 }
    const vertices = (part: RigPart, sample = pose) => deformPart(rig, part, new Map(), sample)
    expect(vertices(sclera)[1]).toBeCloseTo(34.8)
    expect(vertices(iris)).toEqual(vertices(sclera))
    expect(vertices(lashes)[1]).toBeCloseTo(34.8)
    expect([...vertices(other)]).toEqual(other.mesh.vertices)
    expect([...vertices(lashes, { ...pose, eyeOpenL: 1 })]).toEqual(lashes.mesh.vertices)
    lashes.variants.closed = 'closed.png'
    expect(vertices(lashes)[1]).toBeCloseTo(34.8)
    expect([...vertices(lashes, { ...pose, eyeOpenL: 0 })]).toEqual(lashes.mesh.vertices)
  })
})
