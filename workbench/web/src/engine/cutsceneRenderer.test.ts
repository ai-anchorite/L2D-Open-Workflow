import { describe, expect, it } from "vitest";
import { projectPoint3D, type Point } from "./cutsceneEngine";
import { actorCorners, actorSurfaceSize } from "./cutsceneRenderer";
import { defaultActor } from "./cutsceneTypes";

const portrait: Point = [1664, 2496];
const camera = { x: 0, y: 0, z: 0, pitch_deg: 0, yaw_deg: 0, zoom: 1 };
function projected(zoom: number) {
  return actorCorners(defaultActor, 1920, 1080, portrait).map(p =>
    projectPoint3D(p, defaultActor.z, 1920, 1080, 1480, { ...camera, zoom }, 1.08));
}

describe("cutscene actor sampling", () => {
  it("keeps the old 2:3 projection and uses each new rig's logical aspect at the same foot anchor", () => {
    const [x, y] = defaultActor.anchor, { scale } = defaultActor;
    const half = scale * 1080 / (3 * 1920);
    const old = actorCorners(defaultActor, 1920, 1080, portrait);
    const expected = [[x-half,y-scale], [x+half,y-scale], [x+half,y], [x-half,y]];
    old.forEach(([u,v], i) => {
      expect(u).toBeCloseTo(expected[i][0], 12);
      expect(v).toBeCloseTo(expected[i][1], 12);
    });
    const [tl, tr, br, bl] = actorCorners(defaultActor, 1920, 1080, [1600, 900]);
    expect((bl[0]+br[0])/2).toBeCloseTo(x, 12);
    expect(br[1]).toBe(y);
    expect((tr[0]-tl[0])*1920/((bl[1]-tl[1])*1080)).toBeCloseTo(16/9);
  });

  it("samples the projected footprint, including the larger end of a perspective quad", () => {
    const normal = actorSurfaceSize(portrait, projected(1), 8192);
    const close = actorSurfaceSize(portrait, projected(1.75), 8192, normal);
    expect(normal[1]).toBeGreaterThan(1248);
    expect(close[1]).toBeGreaterThan(normal[1]);
    expect(close[0]/close[1]).toBeCloseTo(2/3, 3);
    const wide = actorSurfaceSize([1600,900], [[300,0],[600,0],[1000,300],[0,300]], 4096);
    expect(wide[0]).toBeGreaterThanOrEqual(1250);
    expect(wide[0]/wide[1]).toBeCloseTo(16/9, 2);
  });

  it("reuses buffers during a gentle camera push and releases excess pixels after pulling back", () => {
    const original = actorSurfaceSize(portrait, projected(1), 8192);
    for (let i=0; i<=120; ++i)
      expect(actorSurfaceSize(portrait, projected(1+.08*i/120), 8192, original)).toBe(original);
    const far = actorSurfaceSize(portrait, projected(.4), 8192, original);
    expect(far[1]).toBeLessThan(original[1]/2);
  });

  it("caps both axes and the total pixel cost even for extreme zoom", () => {
    const quad = projected(200);
    for (const rig of [portrait, [1024,1024], [4096,768], [40,2000]] as Point[]) {
      const [w,h] = actorSurfaceSize(rig, quad, 8192);
      expect(w*h).toBeLessThanOrEqual(4 * 1024 * 1024);
      expect(Math.max(w,h)).toBeLessThanOrEqual(8192);
      const limited = actorSurfaceSize(rig, quad, 1024, [w,h]);
      expect(Math.max(...limited)).toBe(1024);
      expect(Math.min(...limited)).toBeGreaterThan(0);
      expect(actorSurfaceSize(rig, quad, 1024, limited)).toBe(limited);
    }
  });
});
