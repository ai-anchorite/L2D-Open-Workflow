import type { Mesh } from './types'

type Geometry = Pick<Mesh, 'vertices' | 'uvs' | 'triangles'>
type Weights = Map<number, number>

function copyGeometry(mesh: Mesh, geometry: Geometry): Mesh {
  return {
    ...mesh, bone_ids: mesh.bone_ids.slice(),
    vertices: geometry.vertices.slice(), triangles: geometry.triangles.slice(), uvs: geometry.uvs.slice(),
    skin_indices: mesh === geometry ? mesh.skin_indices.slice() : new Array(2 * geometry.vertices.length),
    skin_weights: mesh === geometry ? mesh.skin_weights.slice() : new Array(2 * geometry.vertices.length),
  }
}

function accumulate(weights: Weights, source: Mesh, vertex: number, scale: number) {
  if (scale <= 0) return
  for (let i = 4 * vertex; i < 4 * vertex + 4; i++) {
    const id = source.skin_indices[i], w = source.skin_weights[i] * scale
    if (w > 0) weights.set(id, (weights.get(id) ?? 0) + w)
  }
}

function pack(mesh: Mesh, vertex: number, weights: Weights) {
  const top = [...weights].sort(([a,x], [b,y]) => y - x || a - b).slice(0, 4)
  const total = top.reduce((s, [,w]) => s + w, 0)
  if (!(total > 0)) throw new Error('源网格缺少可用的蒙皮权重')
  let prefix = 0
  for (let j = 0; j < 4; j++) {
    const i = 4 * vertex + j
    mesh.skin_indices[i] = top[j]?.[0] ?? 0
    const w = j >= top.length ? 0 : j === top.length-1 ? 1-prefix : Math.min(1-prefix, top[j][1]/total)
    mesh.skin_weights[i] = w
    prefix += w
  }
}

type Box = { x0: number; y0: number; x1: number; y1: number }
type Face = Box & { a: number; b: number; c: number }
type Node = Box & ({ faces: Face[] } | { left: Node; right: Node })

// A small bounding-volume hierarchy handles both interior hits and exact nearest
// surface queries, including points outside the bounds or inside an alpha hole.
function partition(faces: Face[]): Node {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
  for (const f of faces) {
    x0 = Math.min(x0, f.x0); x1 = Math.max(x1, f.x1)
    y0 = Math.min(y0, f.y0); y1 = Math.max(y1, f.y1)
  }
  if (faces.length <= 8) return { x0, x1, y0, y1, faces }
  faces.sort(x1-x0 > y1-y0
    ? (a, b) => (a.x0+a.x1) - (b.x0+b.x1)
    : (a, b) => (a.y0+a.y1) - (b.y0+b.y1))
  const mid = Math.floor(faces.length / 2)
  return { x0, x1, y0, y1, left: partition(faces.slice(0,mid)), right: partition(faces.slice(mid)) }
}

function surfaceIndex({ vertices: p, triangles: t }: Mesh) {
  const faces: Face[] = []
  // Point-only input has no edges, so use the nearest existing vertex.
  for (let i = 0; i < (t.length ? t.length / 3 : p.length / 2); i++) {
    const a = t[3*i] ?? i, b = t[3*i+1] ?? i, c = t[3*i+2] ?? i
    faces.push({ a, b, c,
      x0: Math.min(p[2*a], p[2*b], p[2*c]), x1: Math.max(p[2*a], p[2*b], p[2*c]),
      y0: Math.min(p[2*a+1], p[2*b+1], p[2*c+1]), y1: Math.max(p[2*a+1], p[2*b+1], p[2*c+1]) })
  }
  return partition(faces)
}

function project(source: Mesh, root: Node, x: number, y: number): Weights {
  const p = source.vertices
  let best = Infinity, u = 0, v = 0, w = 0, i = 0, j = 0, k = 0
  function distance(box: Box) {
    const dx = Math.max(box.x0-x, 0, x-box.x1), dy = Math.max(box.y0-y, 0, y-box.y1)
    return dx*dx + dy*dy
  }
  function edge(a: number, b: number) {
    const dx = p[2*b]-p[2*a], dy = p[2*b+1]-p[2*a+1]
    const px = x-p[2*a], py = y-p[2*a+1], length2 = dx*dx + dy*dy
    const t = length2 ? Math.max(0, Math.min(1, (px*dx+py*dy)/length2)) : 0
    const d2 = (px-t*dx)**2 + (py-t*dy)**2
    if (d2 < best) {
      best = d2
      i = a; j = b; u = 1-t; v = t; w = 0
    }
  }
  function visit(node: Node, lowerBound: number) {
    if (lowerBound >= best) return
    if ('faces' in node) {
      for (const f of node.faces) {
        if (distance(f) >= best) continue
        const { a, b, c } = f
        const ax = p[2*a], ay = p[2*a+1], px = x-ax, py = y-ay
        const bx = p[2*b]-ax, by = p[2*b+1]-ay, cx = p[2*c]-ax, cy = p[2*c+1]-ay
        const det = bx*cy-by*cx
        if (det !== 0) {
          const wb = (px*cy-py*cx)/det, wc = (py*bx-px*by)/det, wa = 1-wb-wc
          if (wa >= 0 && wb >= 0 && wc >= 0) {
            best = 0
            i = a; j = b; k = c; u = wa; v = wb; w = wc
            return
          }
        }
        edge(a,b); edge(b,c); edge(c,a)
      }
    } else {
      const l = distance(node.left), r = distance(node.right)
      if (l <= r) { visit(node.left,l); visit(node.right,r) }
      else { visit(node.right,r); visit(node.left,l) }
    }
  }
  visit(root, 0)
  const weights: Weights = new Map()
  accumulate(weights, source, i, u)
  accumulate(weights, source, j, v)
  accumulate(weights, source, k, w)
  // A weak fourth and fifth bone can trade places between adjacent samples.
  // Subtract the weak cutoff before packing so the switching slot tends to zero
  // at a tie. Fade this out between 4% and 6% to preserve substantial blends.
  if (weights.size > 4) {
    const ranked = [...weights.values()].sort((a,b) => b-a)
    const fifth = ranked[4]
    const cutoff = fifth * Math.max(0, Math.min(1, (.06-fifth)/.02))
    if (cutoff > 0 && cutoff < ranked[0]) {
      for (const [bone, value] of weights) {
        if (value <= cutoff) weights.delete(bone)
        else weights.set(bone, value-cutoff)
      }
    }
  }
  return weights
}

// A small detached speck can straddle the bisector of two distant surface
// patches. Per-corner projection would then tear it apart. Restrict the fix to
// isolated components whose entire bounding rectangle misses the old surface.
function bindSpecks(source: Mesh, root: Node, mesh: Mesh, exact: Uint8Array) {
  const { vertices: p, triangles: t } = mesh
  const links = Array.from({ length: p.length / 2 }, () => [] as number[])
  for (let i = 0; i < t.length; i += 3) {
    links[t[i]].push(t[i+1]); links[t[i+1]].push(t[i+2]); links[t[i+2]].push(t[i])
  }
  const seen = new Uint8Array(links.length)
  for (let start = 0; start < links.length; start++) {
    if (seen[start] || !links[start].length) continue
    const group = [start]
    seen[start] = 1
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
    for (let k = 0; k < group.length; k++) {
      const i = group[k], x = p[2*i], y = p[2*i+1]
      x0 = Math.min(x0,x); x1 = Math.max(x1,x)
      y0 = Math.min(y0,y); y1 = Math.max(y1,y)
      for (const j of links[i]) if (!seen[j]) { seen[j] = 1; group.push(j) }
    }
    const span = Math.max(x1-x0, y1-y0)
    if (span > 16 || group.some(i => exact[i])) continue
    // Beyond four pixels only group remote fragments. Require a clear margin
    // of eight fragment widths to avoid stiffening ordinary nearby detail.
    const margin = span > 4 ? 8*span : 0
    x0 -= margin; y0 -= margin; x1 += margin; y1 += margin
    const cx = (x0+x1)/2, cy = (y0+y1)/2, v = source.vertices
    const overlaps = (b: Box) => b.x0 <= x1 && b.x1 >= x0 && b.y0 <= y1 && b.y1 >= y0
    function touches(node: Node): boolean {
      if (!overlaps(node)) return false
      if (!('faces' in node)) return touches(node.left) || touches(node.right)
      return node.faces.some(f => {
        if (!overlaps(f)) return false
        // Remaining separating axes are the old triangle's edge normals.
        const ids = [f.a, f.b, f.c]
        for (let k = 0; k < 3; k++) {
          const a = 2*ids[k], b = 2*ids[(k+1)%3], c = 2*ids[(k+2)%3]
          const nx = v[b+1]-v[a+1], ny = v[a]-v[b]
          const mid = nx*(cx-v[a]) + ny*(cy-v[a+1])
          const half = (Math.abs(nx)*(x1-x0) + Math.abs(ny)*(y1-y0))/2
          const tip = nx*(v[c]-v[a]) + ny*(v[c+1]-v[a+1])
          if (mid-half > Math.max(0,tip) || mid+half < Math.min(0,tip)) return false
        }
        return true
      })
    }
    if (touches(root)) continue
    const weights = project(source, root, cx, cy)
    for (const i of group) pack(mesh, i, weights)
  }
}

// On a needle triangle, swapping even the fourth bone across a very short edge
// can reverse the face. Share a midpoint only for an isolated switching pair.
function bindShortEdges(source: Mesh, root: Node, mesh: Mesh, exact: Uint8Array) {
  const {vertices: p, triangles: t, skin_indices: ids, skin_weights: weights} = mesh
  const partner = new Map<number, number>()
  function link(a: number, b: number) {
    partner.set(a, !partner.has(a) || partner.get(a) === b ? b : -1)
  }
  const length2 = (a: number, b: number) => (p[2*a]-p[2*b])**2 + (p[2*a+1]-p[2*b+1])**2
  for (let i = 0; i < t.length; i += 3) {
    const a = t[i], b = t[i+1], c = t[i+2]
    const lengths = [length2(a,b), length2(b,c), length2(c,a)]
    const limit = .01*Math.max(...lengths)
    for (let j = 0; j < 3; j++) {
      if (lengths[j] >= limit || lengths[j] > 64 || !lengths[j]) continue
      const u = t[i+j], v = t[i+(j+1)%3]
      if (exact[u] || exact[v] || weights[4*u+3] < .001 || weights[4*v+3] < .001 ||
          ids[4*u+3] === ids[4*v+3]) continue
      const first = ids.slice(4*u,4*u+3), second = ids.slice(4*v,4*v+3)
      if (!first.every(id => second.includes(id))) continue
      link(u,v); link(v,u)
    }
  }
  for (const [u,v] of partner) {
    if (u >= v || partner.get(v) !== u) continue
    const row = project(source, root, (p[2*u]+p[2*v])/2, (p[2*u+1]+p[2*v+1])/2)
    pack(mesh, u, row)
    pack(mesh, v, row)
  }
}

/** Rebind new geometry to an existing painted surface in rest-canvas pixels. */
export function transferWeights(source: Mesh, geometry: Geometry): Mesh {
  const result = copyGeometry(source, geometry)
  if (source === geometry) return result
  const positions = new Map<string, number>()
  const seams = new Map<string, number[]>()
  for (let i = 0; i < source.vertices.length; i += 2) {
    const key = source.vertices[i] + ',' + source.vertices[i+1]
    const first = positions.get(key)
    if (first === undefined) positions.set(key, i/2)
    else {
      const matches = seams.get(key) ?? [first]
      matches.push(i/2)
      seams.set(key, matches)
    }
  }
  const exact = new Uint8Array(geometry.vertices.length / 2)
  let root: Node | undefined
  for (let i = 0; i < geometry.vertices.length; i += 2) {
    const x = geometry.vertices[i], y = geometry.vertices[i+1]
    const key = x + ',' + y
    let old = positions.get(key)
    const duplicates = seams.get(key)
    if (duplicates) {
      // Disconnected surfaces may share a position. Prefer the original UV seam.
      const matches = (v: number) => source.uvs[2*v] === geometry.uvs[i] && source.uvs[2*v+1] === geometry.uvs[i+1]
      old = duplicates.includes(i/2) && matches(i/2) ? i/2 : duplicates.find(matches) ?? old
    }
    if (old !== undefined) {
      exact[i/2] = 1
      // Preserve authored slot order and padding at vertices that survived the edit.
      for (let j = 0; j < 4; j++) {
        result.skin_indices[2*i+j] = source.skin_indices[4*old+j]
        result.skin_weights[2*i+j] = source.skin_weights[4*old+j]
      }
    } else {
      root ??= surfaceIndex(source)
      pack(result, i/2, project(source, root, x, y))
    }
  }
  if (root) {
    bindSpecks(source, root, result, exact)
    bindShortEdges(source, root, result, exact)
  }
  return result
}

/** Inverse-length weighted Jacobi passes. Hard-bound vertices are fixed anchors.
 * Edges use vertex indices so overlapping but disconnected pieces stay separate. */
export function smoothTopology(mesh: Mesh, strength: number, iterations: number): Mesh {
  const { vertices, triangles } = mesh
  const result = copyGeometry(mesh, mesh)
  const mix = Number.isFinite(strength) ? Math.min(1, strength) : 0
  const passes = Number.isFinite(iterations) ? Math.floor(iterations) : 0
  if (mix <= 0 || passes < 1) return result
  const edges = Array.from({ length: vertices.length / 2 }, () => new Map<number, number>())
  for (let t = 0; t < triangles.length; t += 3) {
    for (let j = 0; j < 3; j++) {
      const a = triangles[t+j], b = triangles[t+(j+1)%3]
      const len = Math.hypot(vertices[2*a]-vertices[2*b], vertices[2*a+1]-vertices[2*b+1])
      if (len > 0) { edges[a].set(b,1/len); edges[b].set(a,1/len) }
    }
  }
  const active: number[] = []
  edges.forEach((links, i) => {
    const row: Weights = new Map()
    accumulate(row, mesh, i, 1)
    if (!links.size || row.size <= 1) return
    const sum = [...links.values()].reduce((s, w) => s+w, 0)
    for (const [j, w] of links) links.set(j, mix*w/sum)
    active.push(i)
  })
  if (!active.length) return result
  // Alternate buffers instead of cloning the whole mesh on every iteration.
  let prev = mesh, next = result
  const scratch = passes > 1 ? { ...result, skin_indices: mesh.skin_indices.slice(), skin_weights: mesh.skin_weights.slice() } : result
  const row: Weights = new Map()
  for (let pass = 0; pass < passes; pass++) {
    for (const i of active) {
      row.clear()
      accumulate(row, prev, i, 1-mix)
      for (const [j, factor] of edges[i]) accumulate(row, prev, j, factor)
      pack(next, i, row)
    }
    prev = next
    next = next === result ? scratch : result
  }
  return prev
}
