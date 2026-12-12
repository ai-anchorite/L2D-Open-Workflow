import { describe, expect, it } from 'vitest'
import { analyzeFaceAlpha, analyzeFaceTexture, profileAt } from './faceProfiles'

describe('face texture profiles', () => {
  it('excludes transparent padding and measures the alpha-weighted center in UV space', () => {
    const alpha = new Uint8ClampedArray([
      1,   0,   0, 0,
      0, 240, 240, 0,
      0,  80,  80, 0,
      0,   0,   0, 1,
    ])
    const profile = analyzeFaceAlpha(alpha, 4, 4)!
    expect(profile.bounds).toEqual([.25, .25, .75, .75])
    alpha.fill(0)
    for (const u of [-1, 0, .5, 1, 2]) {
      expect(profileAt(profile, u)).toEqual({ top: .25, bottom: .75, center: 1.75 / 4 })
    }
  })

  it('interpolates a broken diagonal stroke at texel centers and holds the nearest end in the margins', () => {
    const alpha = new Uint8Array(7 * 5)
    alpha[1 + 7] = alpha[5 + 7 * 3] = 255
    const profile = analyzeFaceAlpha(alpha, 7, 5)!
    expect(profileAt(profile, 0).center).toBeCloseTo(1.5 / 5)
    expect(profileAt(profile, 1).center).toBeCloseTo(3.5 / 5)
    expect(profileAt(profile, .5).center).toBeCloseTo(.5)
    expect(profileAt(profile, 3 / 7).center).toBeCloseTo(2.25 / 5)
  })

  it('smooths isolated steps without losing the unsmoothed ink bounds', () => {
    const alpha = new Uint8Array(5 * 5)
    for (let x = 0; x < 5; x++) alpha[x + (x === 2 ? 0 : 10)] = 255
    const profile = analyzeFaceAlpha(alpha, 5, 5)!
    expect(profile.bounds).toEqual([0, 0, 1, .6])
    expect(profileAt(profile, .5).center).toBeGreaterThan(.1)
    expect(profileAt(profile, .5).center).toBeLessThan(.5)
    for (let i = 0; i <= 50; i++) {
      const { top, center, bottom } = profileAt(profile, i / 50)
      expect(top).toBeLessThanOrEqual(center)
      expect(center).toBeLessThanOrEqual(bottom)
    }
  })

  it('keeps single-pixel features usable and rejects invalid or transparent inputs', () => {
    const single = analyzeFaceAlpha(new Uint8Array([255]), 1, 1)!
    expect(profileAt(single, .5)).toEqual({ top: 0, center: .5, bottom: 1 })
    expect(analyzeFaceAlpha(new Uint8Array(4), 2, 2)).toBeUndefined()
    expect(analyzeFaceAlpha(new Uint8Array(4), 1, 2)).toBeUndefined()
    expect(analyzeFaceAlpha(new Uint8Array(0), 0, 0)).toBeUndefined()
    expect(analyzeFaceAlpha(new Uint8Array(3), 1.5, 2)).toBeUndefined()
    expect(analyzeFaceTexture({ width: 0, height: 0 } as ImageBitmap)).toBeUndefined()
  })
})
