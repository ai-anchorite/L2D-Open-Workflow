import type { Mesh, RigPart } from './types'

const maxVertices = 1024
const maxTriangles = 2048

// Rotate the triangle's index order without changing its winding. Rectangular
// cages can then have twice as many samples along a lid or lip as across it.
function horizontalEdge(mesh: Mesh, i: number) {
  for (let j = 0; j < 3; ++j) {
    const a = mesh.triangles[i+j], b = mesh.triangles[i+(j+1)%3]
    if (mesh.uvs[2*a+1] === mesh.uvs[2*b+1] && mesh.uvs[2*a] !== mesh.uvs[2*b]) return j
  }
  return -1
}

// A,C share the authored diagonal. Only an affine UV rectangle permits
// reconnecting samples across that edge without changing the texture map.
function rectangle(mesh: Mesh) {
  const t = mesh.triangles
  if (mesh.vertices.length !== 8 || t.length !== 6 || new Set(t).size !== 4 ||
    new Set(t.slice(0,3)).size !== 3 || new Set(t.slice(3)).size !== 3) return
  const other = t.slice(3), outer = t.slice(0,3).findIndex(i => !other.includes(i))
  if (outer < 0) return
  const a = t[(outer+2)%3], c = t[(outer+1)%3]
  const next = (other.indexOf(a)+1)%3
  if (other[next] !== c) return
  let b = t[outer], d = other[(next+1)%3]
  const reverse = mesh.vertices[2*a] === mesh.vertices[2*b]
  if (reverse) [b,d] = [d,b]
  for (const p of [mesh.vertices,mesh.uvs]) {
    if (p[2*a] === p[2*c] || p[2*a+1] === p[2*c+1] ||
      p[2*a] !== p[2*d] || p[2*b] !== p[2*c] ||
      p[2*a+1] !== p[2*b+1] || p[2*d+1] !== p[2*c+1]) return
  }
  return { a,b,c,d,reverse }
}

// Blend original rows once at each sample, then pack the strongest four bones.
function addWeights(source: Mesh, target: Mesh, ids: number[], weights: number[]) {
  const scores = new Map<number,number>()
  for (let i = 0; i < 3; ++i) {
    if (!weights[i]) continue
    for (let j = 4*ids[i]; j < 4*ids[i]+4; ++j) {
      const index = source.skin_indices[j], score = weights[i] * source.skin_weights[j]
      if (score > 0) scores.set(index, (scores.get(index) ?? 0) + score)
    }
  }
  const top = [...scores].sort(([a,x],[b,y]) => y-x || a-b).slice(0,4)
  const total = top.reduce((sum, [,w]) => sum+w, 0)
  let prefix = 0
  for (let i=0; i<4; ++i) {
    const value = !top[i] ? 0 : i === top.length-1 ? 1-prefix : Math.min(1-prefix, top[i][1]/total)
    target.skin_indices.push(top[i]?.[0] ?? 0)
    target.skin_weights.push(value)
    prefix += value
  }
}

/** Render-only refinement. Keep authored cutouts, UV seams and original vertex
 * indices. The caller can cache the returned mesh for the life of the source. */
export function refineFacePart(part: RigPart): RigPart {
  const source = part.mesh
  if (source.deform_mode !== 'face_cage') return part
  const [nx,ny] = part.id === 'face_base' ? [20,20] : part.id === 'mouth' ? [16,8] : [12,6]
  const count = source.triangles.length / 3
  if (!count || count >= nx*ny || source.vertices.length >= 2*maxVertices) return part

  // Use the same step count on every shared edge. For irregular UV mappings
  // the isotropic lattice is conforming even when neighbouring charts rotate.
  let stretch = nx / ny
  for (let i=0; stretch > 1 && i<source.triangles.length; i+=3)
    if (horizontalEdge(source,i) < 0) stretch = 1
  const steps = Math.max(stretch === 1 ? 2 : 1, Math.round(Math.sqrt(2*nx*ny/(count*stretch))))
  if (count*steps*steps*stretch > maxTriangles) return part
  const scale = steps*stretch
  const mesh: Mesh = {
    ...source, vertices: source.vertices.slice(), uvs: source.uvs.slice(), triangles: [],
    skin_indices: source.skin_indices.slice(), skin_weights: source.skin_weights.slice(),
  }
  const shared = new Map<string,number>()
  function sample(ids: number[], weights: number[]) {
    const corner = weights.indexOf(scale)
    if (corner >= 0) return ids[corner]
    const zero = weights.indexOf(0)
    let key: string | undefined
    if (zero >= 0) {
      const i = (zero+1)%3, j = (zero+2)%3
      const [lo, hi] = ids[i] < ids[j] ? [i,j] : [j,i]
      key = ids[lo] + '/' + ids[hi] + '/' + weights[hi]
      const hit = shared.get(key)
      if (hit !== undefined) return hit
    }
    const id = mesh.vertices.length / 2
    if (key !== undefined) shared.set(key,id)
    const interpolate = (a: number[], k: number) => (
      weights[0]*a[2*ids[0]+k] + weights[1]*a[2*ids[1]+k] + weights[2]*a[2*ids[2]+k]
    ) / scale
    mesh.vertices.push(interpolate(source.vertices,0), interpolate(source.vertices,1))
    mesh.uvs.push(interpolate(source.uvs,0), interpolate(source.uvs,1))
    addWeights(source,mesh,ids,weights)
    return id
  }

  const rect = rectangle(source)
  if (rect) {
    // An eyelid follows a curved line y=f(x). Every triangle must span just
    // two columns, or a near-closed lid can fold across the intermediate column.
    const { a,b,c,d,reverse } = rect
    const grid: number[][] = []
    for (let i=0; i<=ny; ++i) {
      const y = i * stretch
      const row = Array.from({length:nx+1}, (_,x) => x >= y
        ? sample([a,b,c],[scale-x,x-y,y])
        : sample([a,c,d],[scale-y,x,y-x]))
      grid.push(row)
      // Reuse the exact same coordinates even for fractional canvas bounds.
      for (const p of [mesh.vertices,mesh.uvs]) for (let j=0; j<=nx; ++j) {
        p[2*row[j]] = p[2*grid[0][j]]
        p[2*row[j]+1] = p[2*row[0]+1]
      }
      if (!i) continue
      const prev = grid[i-1]
      for (let j=0; j<nx; ++j) {
        const p = prev[j], q = prev[j+1], r = row[j+1], s = row[j]
        if (reverse) mesh.triangles.push(p,r,q, p,s,r)
        else mesh.triangles.push(p,q,r, p,r,s)
      }
    }
    return { ...part, mesh }
  }

  for (let i=0; i<source.triangles.length; i+=3) {
    const base = stretch > 1 ? horizontalEdge(source,i) : 0
    const ids = [0,1,2].map(j => source.triangles[i+(base+j)%3])
    let prev = [ids[2]]
    for (let r=1; r<=steps; ++r) {
      const width = r*stretch
      const row = Array.from({length:width+1}, (_,j) => sample(ids,[width-j,j,scale-width]))
      if (mesh.vertices.length > 2*maxVertices) return part
      for (let j=0; j<width; ++j) {
        const k = j - j%stretch
        mesh.triangles.push(row[j],row[j+1],prev[k])
        if (j+1 < prev.length) mesh.triangles.push(prev[j+1],prev[j],row[k+stretch])
      }
      prev = row
    }
  }
  return { ...part, mesh }
}
