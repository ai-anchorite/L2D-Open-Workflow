import { describe, expect, it } from "vitest";
import { adaptiveGeometry } from "./adaptiveGeometry";

type Geometry = ReturnType<typeof adaptiveGeometry>;
const mask = (w: number, h: number, value: (x: number, y: number) => number) =>
  Uint8Array.from({length: w * h}, (_, i) => value(i % w, Math.floor(i / w)));

// Check the actual indexed triangles, including edges between coarse and fine cells.
function topology({vertices, triangles, uvs}: Geometry) {
  const n = vertices.length / 2;
  const edges = new Set<number>(), parent = Array.from({length: n}, (_, i) => i);
  function root(i: number): number { return parent[i] === i ? i : parent[i] = root(parent[i]); }
  expect(uvs.length).toBe(vertices.length);
  expect(uvs.every(v => v >= 0 && v <= 1)).toBe(true);
  for (let i = 0; i < triangles.length; i += 3) {
    const [a,b,c] = triangles.slice(i, i + 3);
    for (const [p,q] of [[a,b],[b,c],[c,a]]) {
      const key = p * n + q;
      if (edges.has(key)) throw Error("duplicate oriented edge");
      edges.add(key);
      parent[root(p)] = root(q);
    }
    const x = vertices[2*a], y = vertices[2*a+1];
    const area = (vertices[2*b]-x)*(vertices[2*c+1]-y) - (vertices[2*c]-x)*(vertices[2*b+1]-y);
    if (!(area > 0)) throw Error("collapsed or flipped face");
  }
  for (const key of edges) {
    const a = Math.floor(key / n), b = key % n;
    const x = vertices[2*a], y = vertices[2*a+1];
    const dx = vertices[2*b] - x, dy = vertices[2*b+1] - y;
    for (let k = 0; k < vertices.length; k += 2) {
      const u = vertices[k] - x, v = vertices[k+1] - y;
      if (Math.abs(u*dy - v*dx) < 1e-8 && u*(u-dx)+v*(v-dy) < -1e-8) throw Error("T junction");
    }
  }
  return new Set(parent.map(root)).size;
}

describe("adaptive geometry", () => {
  it("covers a one-pixel translucent strand and keeps separate islands apart", () => {
    const w = 128, h = 84;
    const alpha = mask(w,h,(x,y) => x === y ? 1 : x > y+3 && x < y+13 ? 180 : 0);
    const mesh = adaptiveGeometry(alpha,w,h,[8,-30,256,84],[]);
    expect(topology(mesh)).toBe(2);
    const { uvs, vertices, triangles } = mesh;
    for (let i=0; i<uvs.length; i+=2) {
      expect(vertices[i]).toBeCloseTo(8 + uvs[i]*256);
      expect(vertices[i+1]).toBeCloseTo(-30 + uvs[i+1]*84);
    }
    const inside = (a: number, b: number, x: number, y: number) =>
      (uvs[2*b]-uvs[2*a])*(y-uvs[2*a+1]) >= (uvs[2*b+1]-uvs[2*a+1])*(x-uvs[2*a])-1e-10;
    for (let i = 0; i < alpha.length; ++i) if (alpha[i]) {
      const x = (i%w+.5)/w, y = (Math.floor(i/w)+.5)/h;
      let found = false;
      for (let j=0; j<triangles.length && !found; j+=3) {
        const a = triangles[j], b = triangles[j+1], c = triangles[j+2];
        found = inside(a,b,x,y) && inside(b,c,x,y) && inside(c,a,x,y);
      }
      if (!found) throw Error("uncovered alpha pixel");
    }
  });

  it("increases resolution near a canvas-space joint without introducing T junctions", () => {
    const alpha = new Uint8Array(512 * 512).fill(255);
    const mesh = adaptiveGeometry(alpha,512,512,[200,300,512,512],[[328,428]]);
    const nearby = (u: number) => mesh.uvs.filter((v,i,a) => i%2===0 &&
      Math.abs(v-u)<.12 && Math.abs(a[i+1]-u)<.12).length;
    expect(nearby(.25)).toBeGreaterThan(nearby(.75));
    expect(topology(mesh)).toBe(1);
    expect(mesh.vertices.length/2).toBeLessThan(800);
    const coarse = adaptiveGeometry(alpha,512,512,[200,300,512,512],[],.6);
    const fine = adaptiveGeometry(alpha,512,512,[200,300,512,512],[],2);
    expect(coarse.vertices.length).toBeLessThan(mesh.vertices.length);
    expect(fine.vertices.length).toBeGreaterThan(mesh.vertices.length);
  });

  it("trims empty borders and maintains a bounded mesh for narrow or tiny textures", () => {
    const alpha = mask(3,8192,x => x === 1 ? 0 : 16);
    const mesh = adaptiveGeometry(alpha,3,8192,[0,0,3,8192],[],2);
    expect(mesh.vertices.length/2).toBeLessThan(2048);
    expect(topology(mesh)).toBe(2);
    const dot = adaptiveGeometry(mask(10,10,(x,y) => x===4 && y===6 ? 1 : 0),10,10,[0,0,10,10],[]);
    expect(topology(dot)).toBe(1);
    expect(dot.vertices.length).toBe(8);
    expect(Math.min(...dot.vertices)).toBe(4);
    expect(Math.max(...dot.vertices)).toBe(7);
    expect(() => adaptiveGeometry(new Uint8Array(16),4,4,[0,0,4,4],[])).toThrow(/透明/);
  });
});
