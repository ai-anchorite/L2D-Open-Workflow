import type { Mesh, Vec2 } from "./types";

type Geometry = Pick<Mesh, "vertices" | "uvs" | "triangles">;
type Cell = { left: number; top: number; right: number; bottom: number; island: number };
const maxVertices = 4096;
const fragmented = () => new Error("透明图层中独立碎片过多，请清理孤立噪点后重试");

// Label even the faintest pixels. Eight neighbours keep diagonal one-pixel hairs intact.
function labelIslands(alpha: Uint8Array, width: number) {
  const labels = new Uint16Array(alpha.length);
  const queue = new Uint32Array(alpha.length);
  let islands = 0, area = 0;
  for (let start = 0; start < alpha.length; ++start) {
    if (!alpha[start] || labels[start]) continue;
    if (++islands * 4 > maxVertices) throw fragmented();
    labels[start] = islands;
    queue[0] = start;
    let size = 1;
    for (let k = 0; k < size; ++k) {
      const i = queue[k], x = i % width;
      const lo = x === 0 ? 0 : -1, hi = x === width-1 ? 0 : 1;
      for (let row = i-width; row <= i+width; row += width) {
        if (row < 0 || row >= alpha.length) continue;
        for (let j = row+lo; j <= row+hi; ++j) {
          if (!alpha[j] || labels[j]) continue;
          labels[j] = islands;
          queue[size++] = j;
        }
      }
    }
    area += size;
  }
  if (!area) throw Error("图层完全透明，无法生成网格");
  return { labels, area };
}

export function readAlpha(image:HTMLImageElement) {
  const canvas=document.createElement("canvas");
  canvas.width=image.naturalWidth; canvas.height=image.naturalHeight;
  const ctx=canvas.getContext("2d")!;
  ctx.drawImage(image,0,0);
  const pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data;
  const alpha=new Uint8Array(pixels.length/4);
  for(let i=0;i<alpha.length;i++) alpha[i]=pixels[i*4+3];
  return alpha;
}

export function adaptiveGeometry(alpha: Uint8Array, width: number, height: number,
  bounds: [number, number, number, number], joints: readonly Vec2[], density = 1): Geometry {
  const [x, y, w, h] = bounds;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0
    || alpha.length !== width * height || !bounds.every(Number.isFinite) || w <= 0 || h <= 0)
    throw Error("贴图尺寸或画布范围无效");
  density = Number.isFinite(density) ? Math.max(.6, Math.min(2, density)) : 1;
  const { labels, area } = labelIslands(alpha, width);
  const sx = w / width, sy = h / height;
  const step = Math.max(16, Math.sqrt(area * sx * sy / 138), Math.max(w,h) / 43) / density;
  const jointRadius = step * .62;
  const cells: Cell[] = [];

  // Pixel-aligned bisection covers complete texels. Crop each child independently
  // and force further splits whenever the box includes more than one island.
  function split(x0: number, y0: number, x1: number, y1: number, isolated = false) {
    let left = x1, top = y1, right = x0, bottom = y0, island = 0, count = 0;
    let firstRight = 0, firstBottom = 0, otherLeft = x1, otherTop = y1;
    for (let row = y0; row < y1; ++row) {
      let p = row * width + x0;
      for (let col = x0; col < x1; ++col, ++p) {
        const id = labels[p];
        if (!id) continue;
        island ||= id;
        if (id === island) {
          firstRight = Math.max(firstRight, col+1);
          firstBottom = row+1;
        } else {
          otherLeft = Math.min(otherLeft, col);
          otherTop = Math.min(otherTop, row);
        }
        ++count;
        left = Math.min(left, col);
        top = Math.min(top, row);
        right = Math.max(right, col+1);
        bottom = row+1;
      }
    }
    if (!count) return;
    const mixed = otherLeft < x1;
    const wet = { left, top, right, bottom };
    // Once the parent contains only one island, keep the shared subdivision grid.
    // Independent tight crops on each side create 1px slivers at shared edges.
    if (isolated) {
      left = x0; top = y0; right = x1; bottom = y1;
    }
    const nx = right-left, ny = bottom-top;
    const near = joints.some(([jx,jy]) =>
      jx >= x+left*sx-jointRadius && jx <= x+right*sx+jointRadius &&
      jy >= y+top*sy-jointRadius && jy <= y+bottom*sy+jointRadius);
    const target = step * (near ? .56 : count < nx*ny*.95 ? 1.23 : 1.45);
    const dx = nx > 1 ? nx*sx : 0, dy = ny > 1 ? ny*sy : 0;
    if (!mixed && Math.max(dx,dy) <= target) {
      if (cells.length >= maxVertices) throw fragmented();
      if (isolated) {
        const mx = left + Math.floor(nx/2), my = top + Math.floor(ny/2);
        const pad = step * .10;
        if ((wet.left - mx)*sx >= pad) left = mx;
        if ((mx - wet.right)*sx >= pad) right = mx;
        if ((wet.top - my)*sy >= pad) top = my;
        if ((my - wet.bottom)*sy >= pad) bottom = my;
      }
      cells.push({ left, top, right, bottom, island });
      return;
    }
    // Separate parallel strips before subdividing their long axis.
    const gapX = mixed && firstRight <= otherLeft, gapY = mixed && firstBottom <= otherTop;
    if (gapX || (!gapY && dx >= dy)) {
      const m = gapX ? firstRight : left + Math.floor(nx/2);
      split(left, top, m, bottom, !mixed);
      split(m, top, right, bottom, !mixed);
    } else {
      const m = gapY ? firstBottom : top + Math.floor(ny/2);
      split(left, top, right, m, !mixed);
      split(left, m, right, bottom, !mixed);
    }
  }
  split(0, 0, width, height);

  // Collect the corners first. A coarse cell must include all neighbours' edge
  // subdivisions, even if trimming introduced several unevenly spaced points.
  const rows = new Map<number, Set<number>>(), cols = new Map<number, Set<number>>();
  function include(lines: Map<number, Set<number>>, line: number, a: number, b: number) {
    if (!lines.has(line)) lines.set(line, new Set());
    lines.get(line)!.add(a).add(b);
  }
  for (const {left,top,right,bottom} of cells) {
    include(rows,top,left,right);
    include(rows,bottom,left,right);
    include(cols,left,top,bottom);
    include(cols,right,top,bottom);
  }
  function between(line: Set<number>, a: number, b: number) {
    return [...line].filter(v => v > a && v < b).sort((a,b) => a-b);
  }
  const vertices: number[] = [], uvs: number[] = [], triangles: number[] = [];
  const indices = new Map<string,number>();
  for (const {left,top,right,bottom,island} of cells) {
    function vertex(px: number, py: number) {
      // Independent islands may touch the same cell corner without sharing weights.
      const key = island + "/" + px + "/" + py;
      const old = indices.get(key);
      if (old !== undefined) return old;
      const id = indices.size;
      if (id >= maxVertices) throw fragmented();
      indices.set(key,id);
      vertices.push(x + px*sx, y + py*sy);
      uvs.push(px/width, py/height);
      return id;
    }
    const rim = [
      vertex(left,top), ...between(rows.get(top)!,left,right).map(v=>vertex(v,top)),
      vertex(right,top), ...between(cols.get(right)!,top,bottom).map(v=>vertex(right,v)),
      vertex(right,bottom), ...between(rows.get(bottom)!,left,right).reverse().map(v=>vertex(v,bottom)),
      vertex(left,bottom), ...between(cols.get(left)!,top,bottom).reverse().map(v=>vertex(left,v)),
    ];
    if (rim.length === 4) triangles.push(rim[0],rim[1],rim[2],rim[0],rim[2],rim[3]);
    else {
      const center = vertex((left+right)/2, (top+bottom)/2);
      for (let i = 0; i < rim.length; ++i) triangles.push(center, rim[i], rim[(i+1)%rim.length]);
    }
  }
  improveDiagonals(vertices, triangles);
  return { vertices, uvs, triangles };
}

// Local diagonal swaps improve needle-shaped faces at the edge of an island.
// Accept only convex pairs with a better worst area-to-edge ratio. Borders stay fixed.
function improveDiagonals(v: number[], t: number[]) {
  function quality(a: number, b: number, c: number) {
    const x = v[2*b]-v[2*a], y = v[2*b+1]-v[2*a+1];
    const u = v[2*c]-v[2*a], z = v[2*c+1]-v[2*a+1];
    return (x*z-y*u) / (x*x+y*y+u*u+z*z+(x-u)**2+(y-z)**2);
  }
  for (let pass = 0; pass < 4; ++pass) {
    const edges = new Map<number,number>(), changed = new Set<number>();
    for (let i = 0; i < t.length; i += 3) {
      for (let j = 0; j < 3; ++j) {
        const a = t[i+j], b = t[i+(j+1)%3], c = t[i+(j+2)%3];
        const reverse = edges.get(b*maxVertices+a);
        if (reverse === undefined) { edges.set(a*maxVertices+b, i+j); continue; }
        const k = reverse - reverse%3;
        if (changed.has(k)) continue;
        const d = t[k+(reverse+2)%3];
        const q = Math.min(quality(a,b,c), quality(b,a,d));
        if (q >= .12 || Math.min(quality(c,d,b),quality(d,c,a)) <= q+1e-7) continue;
        t[i] = c; t[i+1] = d; t[i+2] = b;
        t[k] = d; t[k+1] = c; t[k+2] = a;
        changed.add(i);
        changed.add(k);
        break;
      }
    }
    if (!changed.size) break;
  }
}
