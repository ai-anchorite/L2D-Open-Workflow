import { describe, expect, it } from 'vitest'
import { PhysicsRuntime } from './physics'
import type { MeshRig, Vec2 } from './types'

function rig(tip: Vec2): MeshRig {
  return {
    bones: [
      { id: 'Hip', parent: null, head: [0, 0] },
      { id: 'Neck', parent: 'Hip', head: [0, 0] },
      { id: 'Head', parent: 'Neck', head: [0, 0] },
      { id: 'Tassel', parent: 'Head', head: [0, 0], tail: tip, role: 'hair_chain' },
    ],
    physics_chains: [{
      id: 'trim', bone_ids: ['Tassel'], stiffness: 40, damping: 6,
      max_angle_deg: 15, gravity_bias: 0, reaction: 1, wind_scale: 1,
    }],
    motion_params: {
      auto_breath: false, auto_blink: false, waist_wave_enabled: false,
      head_yaw_max: 20, head_pitch_max: 15, head_roll_max: 45,
      hair_sway: 1, wind_strength: 0, wind_angle_deg: 90,
    },
  } as MeshRig
}

describe('pendulum torque', () => {
  it('opposes vertical acceleration on tilted links with no torque along the link', () => {
    function lift(tip: Vec2) {
      const runtime = new PhysicsRuntime(rig(tip))
      expect(runtime.update(.1).bones.Tassel.rotation).toBe(0)
      return runtime.update(1/120, { grab: { boneId: 'Hip', dx: 0, dy: -50 } }).bones.Tassel.rotation
    }
    const right = lift([30, 40])
    expect(right).toBeGreaterThan(0)
    expect(lift([-30, 40])).toBeCloseTo(-right, 10)
    expect(lift([0, 50])).toBe(0)
  })

  it('measures wind across the current world axis after the parent rotates', () => {
    function blow(roll: number) {
      const asset = rig([40, 40])
      asset.physics_chains[0].reaction = 0
      const runtime = new PhysicsRuntime(asset)
      for (let i = 0; i < 16; ++i) runtime.update(.25, { roll })
      asset.motion_params.wind_strength = 1
      return runtime.update(.1, { roll }).bones.Tassel.rotation
    }
    expect(blow(0)).toBeGreaterThan(0)
    expect(blow(Math.PI / 4)).toBeCloseTo(0, 8)
  })

  it('keeps the authored limit in strong gusts and settles after release', () => {
    const asset = rig([30, 40])
    const runtime = new PhysicsRuntime(asset)
    asset.motion_params.wind_strength = 3
    for (let i = 0; i < 180; ++i) {
      const { rotation } = runtime.update(1/60, {
        grab: { boneId: 'Hip', dx: Math.sin(i / 4) * 100, dy: Math.cos(i / 4) * 90 },
      }).bones.Tassel
      expect(Math.abs(rotation)).toBeLessThanOrEqual(Math.PI / 12)
    }
    asset.motion_params.wind_strength = 0
    for (let i = 0; i < 32; ++i) runtime.update(.25)
    expect(runtime.update(.1).bones.Tassel.rotation).toBeCloseTo(0, 6)
  })
})
