/** Top-left origin, in the untrimmed texture's UVs. Each sample is at a column center. */
export interface FaceProfile {
  bounds: [left: number, top: number, right: number, bottom: number]
  top: Float32Array
  bottom: Float32Array
  center: Float32Array
}

/** Read a decoded face layer once, retaining only the three curves and ink bounds. */
export function analyzeFaceTexture(bitmap: ImageBitmap): FaceProfile | undefined {
  if (!bitmap?.width || !bitmap.height || typeof document === 'undefined') return
  const { width, height } = bitmap
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return
  try {
    ctx.drawImage(bitmap, 0, 0)
    const pixels = ctx.getImageData(0, 0, width, height).data
    const alpha = new Uint8Array(width * height)
    for (let i = 0; i < alpha.length; i++) alpha[i] = pixels[4 * i + 3]
    return analyzeFaceAlpha(alpha, width, height)
  } catch {
    // A closed bitmap or blocked canvas readback should leave the original rig usable.
    return
  }
}

/** Row-major 8-bit alpha. Use the eye stencil cutoff to exclude faint padding. */
export function analyzeFaceAlpha(alpha: Uint8Array | Uint8ClampedArray,
  width: number, height: number): FaceProfile | undefined {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
      alpha.length !== width * height) return
  const top = new Float32Array(width)
  const bottom = new Float32Array(width)
  const center = new Float32Array(width)
  const curves = [top, bottom, center]
  let left = width, right = -1, minY = height, maxY = -1
  for (let x = 0; x < width; x++) {
    let first = height, last = -1, mass = 0, moment = 0
    for (let y = 0; y < height; y++) {
      const a = alpha[y * width + x]
      if (a < .15 * 255) continue
      first = Math.min(first, y)
      last = y
      mass += a
      moment += (y + .5) * a
    }
    if (!mass) continue
    top[x] = first / height
    bottom[x] = (last + 1) / height
    center[x] = moment / (mass * height)
    minY = Math.min(minY, first)
    maxY = Math.max(maxY, last)
    left = Math.min(left, x)
    // Bridge gaps between separated strokes without pulling the curve toward zero.
    if (right >= 0 && x > right + 1) {
      for (const row of curves) {
        for (let i = right + 1; i < x; i++)
          row[i] = row[right] + (row[x] - row[right]) * (i - right) / (x - right)
      }
    }
    right = x
  }
  if (right < 0) return
  for (const row of curves) {
    // A short symmetric filter preserves a tilted line and leaves both tips fixed.
    let prev = row[left]
    for (let x = left + 1; x < right; x++) {
      const value = row[x]
      row[x] = (prev + 2 * value + row[x + 1]) / 4
      prev = value
    }
    row.fill(row[left], 0, left)
    row.fill(row[right], right + 1)
  }
  return { top, bottom, center, bounds: [left / width, minY / height,
    (right + 1) / width, (maxY + 1) / height] }
}

/** Linear sampling with clamped ends, matching normalized texture coordinates. */
export function profileAt(profile: FaceProfile, u: number): { top: number; bottom: number; center: number } {
  const width = profile.center.length
  const x = Math.max(0, Math.min(width - 1, (Number.isFinite(u) ? u : .5) * width - .5))
  const lo = Math.floor(x), hi = Math.ceil(x)
  const sample = (row: Float32Array) => row[lo] + (row[hi] - row[lo]) * (x - lo)
  return { top: sample(profile.top), bottom: sample(profile.bottom), center: sample(profile.center) }
}
