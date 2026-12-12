import { readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

// The workbench uses radians. Keep degrees in the report so a failed pose can
// be reproduced without converting its angles or guessing which eye was shut.
function samples(visemes) {
  const cases = [];
  for (const yaw of [0, -25, 25]) for (const pitch of [0, -16, 16]) {
    function add(name, values = {}) {
      const pose = { bones: {}, yaw: yaw*Math.PI/180, pitch: pitch*Math.PI/180, roll: 0,
        gazeX: 0, gazeY: 0, eyeOpen: 1, mouthOpen: 0, mouthSmile: 0, mouthRound: 0,
        browAngle: 0, browY: 0, ...values };
      cases.push({ pose, label: { name, yaw_deg: yaw, pitch_deg: pitch, ...values } });
    }
    add(!yaw && !pitch ? "neutral" : "turn");
    // Bracket both the lash texture blend and the sclera/iris visibility ramp.
    for (const opening of [1.2, .75, .5, .34, .22, .14, .08, 0]) {
      add("left", { eyeOpenL: opening });
      add("right", { eyeOpenR: opening });
      add("both", { eyeOpen: opening });
    }
    for (const sign of [-1, 1]) {
      add("gaze-x", { gazeX: sign });
      add("gaze-y", { gazeY: sign });
      add("smile", { mouthSmile: sign });
      add("brows", { browAngle: sign, browY: sign });
      for (const mouthOpen of [0, .025, .105, .185, .6, 1]) {
        add("mouth", { mouthOpen, mouthRound: sign });
      }
      for (const side of [-1, 1]) for (const mouthRound of [-1, 1]) {
        add("combined", { gazeX: side, gazeY: sign, eyeOpenL: side > 0 ? 1.2 : 0,
          eyeOpenR: side > 0 ? 0 : 1.2, browAngle: side, browY: sign,
          mouthOpen: 1, mouthSmile: sign, mouthRound });
      }
    }
    add("open", { mouthOpen: 1 });
    for (const [letter, shape] of Object.entries(visemes)) add(letter, shape);
  }
  return cases;
}

function area2(p, t, i) {
  const a = 2*t[i], b = 2*t[i+1], c = 2*t[i+2];
  return (p[b]-p[a])*(p[c+1]-p[a+1]) - (p[b+1]-p[a+1])*(p[c]-p[a]);
}

// Load only alpha into memory. Use one Pillow process per rig and keep its
// stderr captured so an invalid texture cannot print the workspace path.
function profilesFor(parts, directory, analyzeFaceAlpha, detail, enabled) {
  const sources=enabled ? detail.detailSources(parts) : new Map();
  const bases = [...new Set(parts.flatMap(p => [p.file,p.variants.closed,p.variants.open]).filter(Boolean))];
  const files = [...new Set([...bases,...Array.from(sources.values(),s=>s.file)])];
  const sizes = new Map();
  const bytes = execFileSync("python", ["-B","-c",`
import json, struct, sys
from pathlib import Path
from PIL import Image
root = Path(sys.argv[1]).resolve()
for name in json.loads(sys.stdin.buffer.read()):
    path = (root / name).resolve()
    if not path.is_relative_to(root):
        raise ValueError("Invalid texture")
    if not path.is_file():
        sys.stdout.buffer.write(struct.pack("<II", 0, 0))
        continue
    with Image.open(path) as im:
        sys.stdout.buffer.write(struct.pack("<II", im.width, im.height))
        sys.stdout.buffer.write(im.convert("RGBA").getchannel("A").tobytes())
`, directory], { input: JSON.stringify(files), stdio: "pipe", maxBuffer: 128*1024*1024 });
  const faceProfiles = new Map();
  let offset = 0;
  for (const file of files) {
    const width = bytes.readUInt32LE(offset), height = bytes.readUInt32LE(offset+4);
    offset += 8;
    const profile = analyzeFaceAlpha(bytes.subarray(offset,offset+width*height),width,height);
    if (profile) {
      sizes.set(file,[width,height]);
      faceProfiles.set(file,profile);
    }
    offset += width*height;
  }
  const hd=detail.resolveDetails(sources,sizes);
  const active=detail.detailProfiles(faceProfiles,hd.files);
  for(const file of files)if(!bases.includes(file))active.delete(file);
  return { faceProfiles:active, fallback: bases.length-active.size, density:hd.stats };
}

async function audit(server, rig, directory) {
  const { solveFK, resolveActiveParts, deformPart, eyeOpenness } = await server.ssrLoadModule("/src/engine/skinning.ts");
  const { refineFacePart } = await server.ssrLoadModule("/src/engine/faceGeometry.ts");
  const { faceVariantMix } = await server.ssrLoadModule("/src/engine/faceDeformers.ts");
  const { analyzeFaceAlpha } = await server.ssrLoadModule("/src/engine/faceProfiles.ts");
  const { visemes } = await server.ssrLoadModule("/src/engine/faceSettings.ts");
  const active = resolveActiveParts(rig).sort((a,b) => a.z_index-b.z_index);
  const facial = p => p.visible && p.mesh.deform_mode === "face_cage";
  const parts = active.map(p => facial(p) ? refineFacePart(p) : p);
  const detail = await server.ssrLoadModule("/src/engine/textureDetail.ts");
  const { faceProfiles, fallback, density } = profilesFor(active.filter(facial), directory, analyzeFaceAlpha,
    detail, rig.character_overrides?.hd_textures!==false);
  const overrides = rig.character_overrides;
  const candidate = { ...rig, parts: active, faceProfiles, character_overrides: { ...overrides,
    face_deformers: { ...overrides?.face_deformers, enabled: true } } };
  const builtin = { ...candidate, character_overrides: { face_deformers: { enabled: true } } };
  const poses = samples(visemes), world = solveFK(candidate);
  function* layers(part) {
    const key = part.variants.closed ? "closed" : "open";
    const variant = { ...part, file: part.variants[key] };
    for (const { pose, label } of poses) {
      const mix = faceVariantMix(part,pose);
      if (mix < 1) yield { layer: part, pose, label };
      if (mix > 0) yield { layer: variant, pose, label: { ...label, variant: key } };
    }
  }
  const rows = [], issues = {};
  let minimum = null, neutral = null;
  const eps = 1e-8;
  for (const [index, part] of parts.entries()) {
    if (!facial(part)) continue;
    const id = /^[^\\/:]+$/.test(part.id) ? part.id : "layer-" + (index+1);
    const { vertices, triangles } = part.mesh;
    const n = triangles.length/3;
    if (!n || !Number.isInteger(n) || !vertices.length || vertices.length%2) throw Error("Invalid topology");
    const row = { part: id, variants: ["closed","open"].filter(k => part.variants?.[k]),
      source_vertices: active[index].mesh.vertices.length/2, vertices: vertices.length/2, triangles: n,
      rest_degenerate: 0, non_finite: 0, flipped: 0, collapsed: 0, hidden_eye_samples: 0, variant_samples: 0,
      tested_triangles: 0, neutral_max_px: 0, minimum: null };
    const rest = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const area = area2(vertices, triangles, 3*i);
      if (!Number.isFinite(area) || Math.abs(area) <= eps) {
        row.rest_degenerate++;
        issues.rest_degenerate ??= { part: id, triangle: i+1 };
      } else rest[i] = area;
    }
    // Constant user warps can deliberately offset neutral. Check the built-in
    // rest pose separately, then scan the actual authored layers, including rest.
    const out = new Float32Array(vertices.length);
    deformPart(builtin, part, world, poses[0].pose, out);
    for (let i = 0; i < out.length; i += 2) {
      const delta = Math.hypot(out[i]-Math.fround(vertices[i]), out[i+1]-Math.fround(vertices[i+1]));
      if (!Number.isFinite(delta)) {
        row.non_finite++;
        issues.non_finite ??= { part: id, vertex: i/2+1, pose: { name: "builtin-neutral" } };
        continue;
      }
      row.neutral_max_px = Math.max(row.neutral_max_px, delta);
      if (!neutral || delta > neutral.delta_px) neutral = { part: id, vertex: i/2+1, delta_px: delta };
    }
    for (const { layer, pose, label } of layers(part)) {
      if (layer !== part) row.variant_samples++;
      deformPart(candidate, layer, world, pose, out);
      for (let i = 0; i < out.length; i += 2) {
        if (!Number.isFinite(out[i]) || !Number.isFinite(out[i+1])) {
          row.non_finite++;
          issues.non_finite ??= { part: id, vertex: i/2+1, pose: label };
        }
      }
      // At or below 0.08 these layers have zero opacity in webglRenderer.
      // Still check their coordinates above. Compression alone is not a flip.
      if (/(?:_iris|_sclera)$/.test(id) && eyeOpenness(id, pose) <= .08) {
        row.hidden_eye_samples++;
        continue;
      }
      for (let i = 0; i < n; i++) {
        if (!rest[i]) continue;
        const ratio = area2(out, triangles, 3*i) / rest[i];
        if (!Number.isFinite(ratio)) continue; // Counted at the offending vertex.
        row.tested_triangles++;
        if (!row.minimum || ratio < row.minimum.signed_area_ratio) {
          row.minimum = { part: id, triangle: i+1, pose: label, signed_area_ratio: ratio };
          if (!minimum || ratio < minimum.signed_area_ratio) minimum = row.minimum;
        }
        if (ratio < 0) {
          row.flipped++;
          issues.flipped ??= { part: id, triangle: i+1, pose: label };
        } else if (ratio <= eps) {
          row.collapsed++;
          issues.collapsed ??= { part: id, triangle: i+1, pose: label };
        }
      }
    }
    rows.push(row);
  }
  if (!rows.length) throw Error("No visible face meshes");
  const totals = Object.fromEntries(["source_vertices","vertices","triangles","tested_triangles","rest_degenerate",
    "non_finite","flipped","collapsed","hidden_eye_samples","variant_samples"].map(key => [key, rows.reduce((n,r) => n+r[key],0)]));
  totals.neutral_max_px = neutral?.delta_px ?? null;
  const ok = !!minimum && !!neutral && !totals.rest_degenerate && !totals.non_finite &&
    !totals.flipped && !totals.collapsed && neutral.delta_px <= .0001;
  return { ok, visible_face_parts: rows.length, poses: poses.length, alpha_profiles: faceProfiles.size,
    fallback_profiles: fallback, hd_textures:density, totals, minimum, neutral, issues, rows,
    scope: "Refined active face geometry only, one-based indices. Inspect textures, masks and occlusion in the workbench." };
}

const [task, output] = process.argv.slice(2);
let stage = "Usage: npm run audit:face -- <task-directory> [new-report.json]";
try {
  if (!task || process.argv.length > 4) throw Error();
  stage = "Cannot read a Recipe A mesh rig";
  const rig = JSON.parse((await readFile(resolve(task,"export","mesh_rig.json"),"utf8")).replace(/^\uFEFF/,""));
  if (rig.schema !== "l2d_mesh_rig/2.0") throw Error();
  stage = "Cannot start the face audit engine";
  const server = await createServer({ root: fileURLToPath(new URL("..",import.meta.url)),
    configFile: false, appType: "custom", logLevel: "silent", server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true } });
  try {
    stage = "Cannot audit face geometry. Check the face modules and visible face_cage meshes";
    const report = await audit(server,rig,resolve(task,"export"));
    const json = JSON.stringify(report,null,2)+"\n";
    if (output) {
      stage = "Cannot save report. Choose a new writable filename";
      await writeFile(output,json,{ flag: "wx" });
      console.log(JSON.stringify({ok: report.ok, poses: report.poses, totals: report.totals, minimum: report.minimum}));
    } else process.stdout.write(json);
    if (!report.ok) process.exitCode = 1;
  } finally { await server.close(); }
} catch (error) {
  // File, parser and loader errors can contain private paths or source data.
  console.error(stage + (error?.code === "EEXIST" ? " (file already exists)" : ""));
  process.exitCode = 2;
}
