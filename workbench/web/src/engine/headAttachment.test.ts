import { describe, expect, it } from 'vitest'
import { deformPart, solveFK } from './skinning'
import type { MeshRig, Pose, RigPart } from './types'

const rig = {
  canvas: [500, 900],
  anchors: { head_pivot: [250, 280] },
  parts: [{ id: 'face_base', bounds: [150, 70, 200, 200] }],
  bones: [
    { id: 'Chest', parent: null, head: [250, 400] },
    { id: 'Head', parent: 'Chest', head: [250, 280] },
    { id: 'Clip', parent: 'Head', head: [240, 100] },
    { id: 'Pendant', parent: 'Clip', head: [240, 110] },
  ],
  motion_params: { face_3d_depth: 1 },
} as MeshRig
const turn = { yaw: .26, pitch: .19 } as Pose

function accessory(bone: string) {
  return {
    id: 'ornament_17', pivot: [250, 80], parallax: [0, 0],
    mesh: {
      deform_mode: 'lbs', vertices: [135, 45, 365, 110],
      bone_ids: [bone], skin_indices: Array(8).fill(0),
      skin_weights: [1, 0, 0, 0, 1, 0, 0, 0],
    },
  } as RigPart
}

describe('weighted head attachments', () => {
  it('turns arbitrary ornaments with the head while preserving their rest shape', () => {
    const part = accessory('Head'), world = solveFK(rig)
    const rest = deformPart(rig, part, world)
    const moved = deformPart(rig, part, world, turn)
    expect([...rest]).toEqual(part.mesh.vertices)
    expect(moved[0]).toBeGreaterThan(rest[0])
    expect(moved[1]).toBeGreaterThan(rest[1])
    expect(moved[2] - moved[0]).toBeCloseTo(rest[2] - rest[0])
    expect(moved[3] - moved[1]).toBeCloseTo(rest[3] - rest[1])
    const flat = { ...rig, motion_params: { ...rig.motion_params, face_3d_depth: 0 } }
    expect(deformPart(flat, part, world, turn)).toEqual(rest)
  })

  it('follows descendants proportionally without disturbing body-only vertices', () => {
    const world = solveFK(rig), part = accessory('Pendant')
    const full = deformPart(rig, part, world, turn)
    const rest = part.mesh.vertices
    expect(full[0]).toBeGreaterThan(rest[0])
    part.mesh.bone_ids.push('Chest')
    part.mesh.skin_indices = [0, 1, 0, 0, 1, 0, 0, 0]
    part.mesh.skin_weights = [.25, .75, 0, 0, 1, 0, 0, 0]
    const mixed = deformPart(rig, part, world, turn)
    expect(mixed[0] - rest[0]).toBeCloseTo(.25 * (full[0] - rest[0]))
    expect(mixed[1] - rest[1]).toBeCloseTo(.25 * (full[1] - rest[1]))
    expect([...mixed.slice(2)]).toEqual(rest.slice(2))
    const body = accessory('Chest')
    expect([...deformPart(rig, body, world, turn)]).toEqual(rest)
  })

  it('rotates the projected offset exactly once in the current head frame', () => {
    const part = accessory('Head')
    const world = solveFK(rig, { Head: { rotation: Math.PI / 2, dx: 7, dy: 9 } })
    const base = deformPart(rig, part, world)
    const moved = deformPart(rig, part, world, turn)
    const offset = deformPart(rig, part, solveFK(rig), turn)
    expect(moved[0] - base[0]).toBeCloseTo(-(offset[1] - part.mesh.vertices[1]))
    expect(moved[1] - base[1]).toBeCloseTo(offset[0] - part.mesh.vertices[0])
  })
})
