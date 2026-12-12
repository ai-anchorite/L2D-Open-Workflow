import type { Mesh } from "./types";

type Buffer = Float32Array | Float64Array;

// Signed, double area. The reference triangle can have either winding.
function area(p: ArrayLike<number>, a: number, b: number, c: number) {
  return (p[b]-p[a]) * (p[c+1]-p[a+1]) - (p[c]-p[a]) * (p[b+1]-p[a+1]);
}

/** Project only near-collapsed skin triangles back onto a positive area constraint.
 * Gradients sum to zero, preserving translation. Never change painted weights or UVs.
 * Face cages deliberately compress eyelids and must not go through this solver. */
export function protectMesh(mesh: Mesh, p: Buffer) {
  if (mesh.deform_mode !== "lbs") return;
  const ix = mesh.triangles, rest = mesh.vertices;
  for (let pass = 0; pass < 12; pass++) {
    let changed = false;
    for (let i = 0; i < ix.length; i += 3) {
      const a = 2*ix[i], b = 2*ix[i+1], c = 2*ix[i+2];
      const ref = area(rest,a,b,c);
      if (Math.abs(ref) < 1e-8) continue;
      const current = area(p,a,b,c);
      if (current / ref >= .1799) continue;
      // Position-based dynamics, equal inverse mass at each corner.
      const ax = p[b+1]-p[c+1], ay = p[c]-p[b];
      const bx = p[c+1]-p[a+1], by = p[a]-p[c];
      const cx = p[a+1]-p[b+1], cy = p[b]-p[a];
      const norm = ax*ax+ay*ay+bx*bx+by*by+cx*cx+cy*cy;
      if (norm < 1e-9) continue;
      const step = (.18*ref-current) / norm;
      // Bound the correction for almost coincident corners.
      const limit = .35 * Math.sqrt(Math.abs(ref)/norm);
      const s = Math.max(-limit, Math.min(limit, step));
      p[a]+=s*ax; p[a+1]+=s*ay;
      p[b]+=s*bx; p[b+1]+=s*by;
      p[c]+=s*cx; p[c+1]+=s*cy;
      changed = true;
    }
    if (!changed) break;
  }
}

export function inspectMesh(mesh: Mesh, p: ArrayLike<number>, onRisk?: (triangle:number,ratio:number)=>void) {
  let minimum = Infinity, triangle = -1, flipped = 0, compressed = 0, invalid = 0;
  const ix = mesh.triangles;
  for (let i = 0; i < ix.length; i += 3) {
    const a = 2*ix[i], b = 2*ix[i+1], c = 2*ix[i+2];
    const ref = area(mesh.vertices,a,b,c);
    const ratio = area(p,a,b,c) / ref;
    if (Math.abs(ref) < 1e-8 || !Number.isFinite(ratio)) { invalid++; continue; }
    if (ratio < .1) onRisk?.(i/3,ratio);
    if (ratio <= 0) flipped++;
    else if (ratio < .1) compressed++;
    if (ratio < minimum) { minimum = ratio; triangle = i/3; }
  }
  return {minimum, triangle, flipped, compressed, invalid};
}
