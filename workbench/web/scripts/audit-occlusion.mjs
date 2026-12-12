// npm run audit:occlusion -- <taskDir> [new.json]
// Read-only. Use a fresh headless browser, the real WebGL compositing path and
// the editor's deterministic performance stream. No server, PNGs or screenshots.
import { readFile, realpath, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const [task, output, extra] = process.argv.slice(2);
let stage = "Usage: npm run audit:occlusion -- <taskDir> [new.json]";

async function launch() {
  stage = "Install workbench development dependencies with npm ci";
  const { chromium } = require("playwright-core");
  stage = "Install Chrome or Edge with WebGL2, or set L2D_CHROME to the Chromium executable";
  const options = { headless: true, args: ["--enable-unsafe-swiftshader"] };
  if (process.env.L2D_CHROME) return chromium.launch({ ...options, executablePath: process.env.L2D_CHROME });
  for (const channel of ["chrome", "msedge"]) {
    try { return await chromium.launch({ ...options, channel }); } catch { /* next browser */ }
  }
  return chromium.launch(options);
}

// The renderer fetches only explicitly listed textures from a virtual origin.
// Never serve arbitrary paths, symlinks outside export, or real internet URLs.
async function mount(page, root, rig) {
  const urls = new Map();
  const add = async file => {
    if (!file) return;
    const path = await realpath(resolve(root, file));
    const rel = relative(root, path);
    if (isAbsolute(rel) || rel.startsWith("..") || !/\.(png|webp|jpe?g)$/i.test(rel)) throw Error();
    urls.set("/files/audit/export/" + file, path);
  };
  const parts = [...rig.parts];
  for (const group of rig.slot_groups ?? []) for (const option of group.options)
    parts.push(...Object.values(option.parts));
  await Promise.all(parts.flatMap(p => [p.file,p.hd_file,p.underlay_file,
    ...Object.values(p.variants ?? {}),...Object.values(p.hd_variants ?? {})]).map(add));
  const origin = "http://audit.invalid";
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: "<body></body>" });
    const path = urls.get(decodeURIComponent(url.pathname));
    return path ? route.fulfill({ path }) : route.abort();
  });
  await page.goto(origin);
}

// Runs in the isolated browser. Coordinates in reports are original canvas
// pixels, top-left origin, regardless of the moving camera used for readback.
async function inspect(rig) {
  const { PortraitRenderer, portraitFrames, solveFK, resolveActiveParts, transformPoint } = Engine;
  const active = resolveActiveParts(rig).filter(p => p.visible);
  const [, , fw, fh] = active.find(p => p.id === "face_base").bounds;
  const pivot = rig.anchors.neck_pivot;
  const width = 2 * Math.ceil(fw * 1.95), height = 2 * Math.ceil(fh * 1.65);
  const minPixels = Math.max(8, Math.round(fw * fh * .00018));
  const canvas = document.createElement("canvas");
  let failed = false;
  const view = new PortraitRenderer(canvas, undefined, () => { failed = true; });
  view.resize(width, height, 1);
  const gl = canvas.getContext("webgl2");
  await view.loadRig(rig, "audit");
  const hd=view.detailStats(), underlays=view.underlayStats();
  if (hd.loaded !== hd.total || underlays.loaded !== underlays.total) throw Error("Invalid supplemental texture");
  if (failed || gl.drawingBufferWidth !== width || gl.drawingBufferHeight !== height) throw Error();
  const rgba = new Uint8Array(width * height * 4);
  const rear = active.find(p => p.id === "back_hair");
  const rearBase = rear && rig.parts.find(p => p.id === rear.id);
  const shoulders = rig.bones.filter(b => /^Shoulder_[LR]$/.test(b.id));
  const list = [], frames = [];
  const neutral = { bones: {}, yaw: 0, pitch: 0, roll: 0, gazeX: 0, gazeY: 0,
    eyeOpen: 1, mouthOpen: 0, mouthSmile: 0, browAngle: 0, browY: 0 };
  for (const [name, extra] of [
    ["blink", {eyeOpen: 0}], ["half-blink", {eyeOpen: .5}],
    ["wink-L", {eyeOpenL: 0}], ["wink-R", {eyeOpenR: 0}],
  ]) frames.push({ name, pose: {...neutral, ...extra} });
  for (const yaw of [-25, 0, 25]) for (const pitch of [-16, 0, 16]) {
    if (yaw || pitch) frames.push({ name: "angle-limit", pose: {...neutral,
      yaw: yaw*Math.PI/180, pitch: pitch*Math.PI/180 } });
  }
  let frame, next;
  for (const sample of portraitFrames(rig)) {
    if (sample.first) { frame = 0; next = 1; }
    // Sample eight instants per action, including both quarter-wave peaks.
    if (++frame === Math.round(next * sample.frames / 8)) {
      next++;
      frames.push({ name: sample.label, seconds: sample.seconds, pose: structuredClone(sample.pose) });
    }
  }

  // Invert each local FK transform, not the screen-space displacement. A hole
  // must have had opaque backing in BOTH the trunk and adjacent moving frame.
  function inverse(m, x, y) {
    x -= m.tx; y -= m.ty;
    const det = m.a*m.d - m.b*m.c;
    return [(m.d*x-m.c*y)/det, (m.a*y-m.b*x)/det];
  }
  function region(world, x, y) {
    const [u,v] = inverse(world.get("Chest"), x, y);
    const dx = Math.abs(u - pivot[0])/fw, dy = (v - pivot[1])/fh;
    const jaw = rig.anchors.head_pivot[1]-.1*fh;
    if (dx < .38 && v >= jaw && dy < .36) return ["head-neck", "Chest", "Head", "Neck"];
    if (dx < .53 && v < jaw && dy > -1.27) return ["face", "Head", "Neck"];
    for (const bone of shoulders) {
      if (dy > -.35 && (u-pivot[0])*(bone.tail[0]-pivot[0]) > 0 &&
          Math.abs(u-bone.tail[0]) < .68*fw && Math.abs(v-bone.tail[1]) < .78*fh)
        return ["hair-" + bone.id, "Chest", bone.id, "Head"];
    }
  }
  function render(pose, offset, front) {
    // Temporarily hide only the rear hair in the in-memory copy. If a gap
    // exposes hair instead of the outside world it is a different review item.
    if (front) rearBase.visible = false;
    view.camera = {zoom: 1, panX: -offset[0], panY: -offset[1]};
    try { view.render(pose, {autoFrame: false}); }
    finally { if (front) rearBase.visible = true; }
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR || !rgba.some((a,i) => i%4===3 && a>=192)) throw Error();
    return rgba;
  }
  const origin = (x, y) => [Math.round(x)-width/2, Math.round(y)-height/2];
  const restOrigin = origin(...pivot);
  function alpha(image, x, y) { return image[4 * ((height-1-y)*width + x) + 3]; }
  // Same alpha thresholds as alphaGaps. Retain the component pixels themselves:
  // a curved gap's bounding box may also contain the outside silhouette.
  const seen = new Uint8Array(width*height), queue = new Uint32Array(width*height);
  function* openings(image) {
    seen.fill(0);
    let size;
    function visit(i) {
      if (!seen[i] && image[4*i+3]<64) { seen[i]=1; queue[size++]=i; }
    }
    for (let i=0; i<seen.length; i++) {
      size=0; visit(i);
      if (!size) continue;
      let left=width, bottom=height, right=0, top=0;
      for (let j=0; j<size; j++) {
        const k=queue[j], x=k%width, y=Math.floor(k/width);
        left=Math.min(left,x); right=Math.max(right,x);
        bottom=Math.min(bottom,y); top=Math.max(top,y);
        if (x) visit(k-1);
        if (x+1<width) visit(k+1);
        if (y) visit(k-width);
        if (y+1<height) visit(k+width);
      }
      if (left && bottom && right<width-1 && top<height-1 && size>=minPixels)
        yield {x:left, y:height-1-top, w:right+1-left, h:top+1-bottom, pixels:queue.subarray(0,size)};
    }
  }
  function backing(rest, matrix, x, y) {
    const [u,v] = inverse(matrix, x+.5, y+.5);
    const i = Math.floor(u)-restOrigin[0], j = Math.floor(v)-restOrigin[1];
    if (i < 1 || i >= width-1 || j < 1 || j >= height-1) return false;
    // One-pixel clearance excludes moving outlines and antialiased fringes.
    for (let a = i-1; a <= i+1; a++) for (let b = j-1; b <= j+1; b++)
      if (alpha(rest, a, b) < 192) return false;
    return true;
  }
  const fullRest = render(undefined, restOrigin, false).slice();
  // Keep the measured neutral vertices, including runtime constraints. Hair
  // and other free meshes may travel far from their nominal bone transforms.
  const tracked = active.filter(p => !p.clip_to && !/^eye_|^brow_|^mouth$/.test(p.id))
    .map(p => ({ part: p, base: view.getDeformedVertices(p.id).slice() }));
  function localMotion({part,base}, points, x, y, radius) {
    const t = part.mesh.triangles;
    let best = radius*radius, shift;
    for (let k=0; k<t.length; k+=3) {
      const a=2*t[k], b=2*t[k+1], c=2*t[k+2];
      const ux=points[b]-points[a], uy=points[b+1]-points[a+1];
      const vx=points[c]-points[a], vy=points[c+1]-points[a+1];
      const rx=x-points[a], ry=y-points[a+1], det=ux*vy-uy*vx;
      const u=(rx*vy-ry*vx)/det, v=(ux*ry-uy*rx)/det;
      if (u>=0 && v>=0 && u+v<=1) {
        const rest = i => (1-u-v)*base[a+i]+u*base[b+i]+v*base[c+i];
        shift = [x-rest(0),y-rest(1)];
        break;
      }
      // The center of a newly opened seam can fall just outside the mesh.
      for (const i of [a,b,c]) {
        const d2=(points[i]-x)**2+(points[i+1]-y)**2;
        if (d2<best) {
          best=d2;
          shift=[points[i]-base[i],points[i+1]-base[i+1]];
        }
      }
    }
    if (shift) return {a:1,b:0,c:0,d:1,tx:shift[0],ty:shift[1]};
  }
  const frontRest = rear ? render(undefined, restOrigin, true).slice() : null;
  const scans = [];
  let rejected = 0;
  for (const {pose, name, seconds} of frames) {
    const world = solveFK(rig, pose.bones);
    const offset = origin(...transformPoint(world.get("Chest"), ...pivot));
    const full = render(pose, offset, false).slice();
    const scan = {name, seconds, yaw_deg: +(pose.yaw*180/Math.PI).toFixed(2),
      pitch_deg: +(pose.pitch*180/Math.PI).toFixed(2), candidates: 0};
    scans.push(scan);
    for (const front of rear ? [false, true] : [false]) {
      const image = front ? render(pose, offset, true) : full;
      const rest = front ? frontRest : fullRest;
      const layers = tracked.filter(t => !front || t.part !== rear)
        .map(t => ({...t, points:view.getDeformedVertices(t.part.id)}));
      for (const gap of openings(image)) {
        const x0 = offset[0]+gap.x, y0 = offset[1]+gap.y;
        const area = region(world, x0+gap.w/2, y0+gap.h/2);
        if (!area) continue;
        const [zone, ...bones] = area;
        const refs = bones.map(id => world.get(id)), nearby = [];
        for (const layer of layers) {
          const m = localMotion(layer,layer.points,x0+gap.w/2,y0+gap.h/2,fw*.1+Math.hypot(gap.w,gap.h)/2);
          if (m) {
            refs.push(m);
            nearby.push(active.indexOf(layer.part));
          }
        }
        if (nearby.length<2) { rejected++; continue; }
        const pixels = gap.pixels.length;
        let supported = 0;
        for (const k of gap.pixels) {
          const x=k%width, y=height-1-Math.floor(k/width);
          if (front && alpha(full,x,y) < 192) continue;
          if (refs.every(m => backing(rest, m, x+offset[0], y+offset[1]))) supported++;
        }
        if (supported < minPixels || supported < .8*pixels) { rejected++; continue; }
        scan.candidates++;
        list.push({ sample: scans.length-1, kind: front ? "rear-hair-exposed" : "transparent",
          zone, bounds: [x0,y0,gap.w,gap.h], nearby, covered_pixels: supported, coverage: +(supported/pixels).toFixed(3) });
      }
    }
  }
  view.dispose();
  const groups = new Map();
  for (const [index, item] of list.entries()) {
    const key = item.zone + "/" + item.kind;
    const group = groups.get(key) ?? {zone:item.zone,kind:item.kind,samples:new Set(),peak:index};
    group.samples.add(item.sample);
    if (item.covered_pixels > list[group.peak].covered_pixels) group.peak = index;
    groups.set(key, group);
  }
  const summary = [...groups.values()].map(g => ({...g, samples:g.samples.size}));
  const publicId = /^(back_hair|body_torso|face_base|arm_[LR]|hair_side_[LR]|hair_bangs|apron_front|earring_[LR])$/;
  return { schema: "occlusion-audit/1", renderer: "workbench-webgl2", canvas: rig.canvas,
    scope: "Enclosed openings near face, neck or shoulders. Silhouette-connected gaps and opaque paint defects are not tested.",
    coordinates: "canvas pixels [left, top, width, height], zero-based sample index",
    nearby: "Zero-based active-layer indices near the opening, not a claim of causality. Peak indexes candidates.",
    hd_textures: {...hd, enabled:rig.character_overrides?.hd_textures!==false},
    underlays: {...underlays, enabled:rig.character_overrides?.occlusion_underlays!==false},
    layer_ids: active.map((p,i) => publicId.test(p.id) ? p.id : "layer-" + i),
    active_layers: active.length, rear_hair_check: !!rear, min_pixels: minPixels,
    summary, samples: scans, rejected_openings: rejected, review_required: !!list.length, candidates: list };
}

async function main() {
  if (!task || extra || (output && !/\.json$/i.test(output))) throw Error();
  stage = "Expected a portrait task with export/mesh_rig.json, a visible face base and head/neck/chest bones";
  const root = await realpath(resolve(task, "export"));
  const rig = JSON.parse((await readFile(resolve(root,"mesh_rig.json"), "utf8")).replace(/^\uFEFF/, ""));
  if (rig.schema !== "l2d_mesh_rig/2.0" || !rig.parts.some(p => p.visible && p.id === "face_base") ||
      !["Head","Neck","Chest"].every(id => rig.bones.some(b => b.id === id))) throw Error();
  stage = "Unable to bundle the workbench renderer; install web dependencies";
  const { build } = createRequire(require.resolve("vite"))("esbuild");
  const bundle = await build({ stdin: {
    resolveDir: fileURLToPath(new URL("../src/engine/", import.meta.url)),
    contents: 'export {PortraitRenderer} from "./webglRenderer";' +
      'export {portraitFrames} from "./deformationAudit"; export {solveFK,resolveActiveParts,transformPoint} from "./skinning";'
  }, write: false, bundle: true, globalName: "Engine", format: "iife", logLevel: "silent" });
  const browser = await launch();
  let report;
  try {
    const page = await browser.newPage({ serviceWorkers: "block" });
    stage = "Missing or invalid layer images in export";
    await mount(page, root, rig);
    stage = "Unable to render this rig; verify WebGL2, active layers, anchors and textures";
    await page.addScriptTag({content: bundle.outputFiles[0].text});
    report = await page.evaluate(inspect, rig);
  } finally { await browser.close(); }
  const json = JSON.stringify(report, null, 2) + "\n";
  stage = "Specify a new writable .json file; existing reports are never replaced";
  if (output) await writeFile(output, json, {flag:"wx"});
  else process.stdout.write(json);
}

main().catch(() => { console.error(stage); process.exitCode = 2; });
