// npm run audit:head -- <taskDir> [new.json]
// Compare the same authored rig twice. Never rebind it or change a task file.
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const rad = Math.PI/180;
const degrees = n => Array.from({length: 2*n+1}, (_,i) => i-n);
const modes = ["off", "on"];
const neutralTolerance = 1e-4;

function makeSamples(rig, solveFK) {
  const cases = [];
  function add(axis, column, yaw, pitch, roll = 0, sway = 0) {
    // Roll is applied through actual FK, not just through the scalar pose field.
    // The neck and head counter the torso as they do in the motion runtime.
    const bone = angle => ({rotation: angle*rad, dx: 0, dy: 0});
    const bones = { Waist:bone(sway*.7), Chest:bone(sway*.3),
      Neck:bone(roll*.22-sway*.45), Head:bone(roll*.78-sway*.55) };
    const pose = { bones, yaw:yaw*rad, pitch:pitch*rad, roll:roll*rad,
      eyeOpen:1, gazeX:0, gazeY:0, mouthOpen:0, mouthSmile:0, mouthRound:0, browY:0, browAngle:0 };
    const angles = { yaw, pitch, roll, sway };
    cases.push({axis, column, angles, pose, world:solveFK(rig,bones)});
  }
  // A complete two-axis grid. Adjacent rows also supply the pitch differences.
  for (const pitch of degrees(16)) for (const yaw of degrees(25))
    add("yaw",yaw+25,yaw,pitch);
  for (const roll of [-14,14]) for (const sway of [-2,2]) for (const pitch of [-16,0,16])
    for (const yaw of degrees(25)) add("tilted-yaw",yaw+25,yaw,pitch,roll,sway);
  for (const sign of [-1,0,1]) for (const roll of degrees(14))
    add("roll",roll+14,25*sign,16*sign,roll,roll/7);
  return cases;
}

function quality() {
  return {non_finite:0, invalid_triangles:0, flipped:0, compressed:0, affected_samples:0, minimum:null};
}

function measure(stats, part, points, pose, inspectMesh) {
  const result = inspectMesh(part.mesh,points);
  stats.invalid_triangles += result.invalid;
  stats.flipped += result.flipped;
  stats.compressed += result.compressed;
  if (result.invalid || result.flipped || result.compressed) stats.affected_samples++;
  if (result.triangle>=0 && (!stats.minimum || stats.minimum.ratio > result.minimum))
    stats.minimum = {ratio:result.minimum, triangle:result.triangle+1, pose};
  for (let i=0;i<points.length;i+=2) {
    if (Number.isFinite(points[i]) && Number.isFinite(points[i+1])) continue;
    stats.non_finite++;
    stats.first_non_finite ??= {vertex:i/2+1,pose};
  }
}

function maximum(stat, px, vertex, pose, axis) {
  if (Number.isFinite(px) && px>stat.px) Object.assign(stat,{px,vertex,pose,axis});
}

function difference(a,b,stat,pose) {
  for (let i=0;i<a.length;i+=2)
    maximum(stat, Math.hypot(a[i]-b[i],a[i+1]-b[i+1]), i/2+1, pose);
}

function span(start,end) {
  let dx=0, dy=0, peak=0;
  for (let i=0;i<end.length;i+=2) {
    const x=end[i]-start[i], y=end[i+1]-start[i+1];
    dx+=x; dy+=y;
    peak=Math.max(peak,Math.hypot(x,y));
  }
  return { mean_shift_px:[dx*2/end.length,dy*2/end.length], largest_vertex_px:peak };
}

// The second finite difference detects a kink, including a single bad vertex.
// A long strand can travel many pixels per degree under a smooth rigid roll;
// require a large relative change of velocity as well as a pixel threshold.
function continuity(stats, history, current, pose, axis, threshold) {
  const {last,prior} = history;
  if (last) for (let i=0;i<current.length;i+=2) {
    const vx=current[i]-last[i], vy=current[i+1]-last[i+1], speed=Math.hypot(vx,vy);
    maximum(stats.max_step,speed,i/2+1,pose,axis);
    if (!prior) continue;
    const ux=last[i]-prior[i], uy=last[i+1]-prior[i+1];
    const bend=Math.hypot(vx-ux,vy-uy);
    maximum(stats.max_second_difference,bend,i/2+1,pose,axis);
    if (bend>threshold && bend>.5*Math.max(speed,Math.hypot(ux,uy))) {
      stats.alerts++;
      stats.first_alert ??= {axis, vertex:i/2+1, pose, second_difference_px:bend};
    }
  }
  history.prior=last;
  history.last=current;
}

function auditPart(part,index,rigs,samples,engine,threshold) {
  const { inspectMesh,protectMesh,deformPart } = engine;
  const {vertices,triangles}=part.mesh;
  if (!vertices.length || vertices.length%2 || !triangles.length || triangles.length%3 ||
      triangles.some(i => !Number.isInteger(i) || i<0 || 2*i>=vertices.length)) throw Error();
  const name = /^[\w-]{1,80}$/.test(part.id) ? part.id : "layer-" + (index+1);
  const row = {part:name,vertices:vertices.length/2,triangles:triangles.length/3,
    invalid_rest:inspectMesh(part.mesh,vertices).invalid,
    neutral_delta:{px:0}, max_mode_delta:{px:0}};
  const history = {};
  for (const mode of modes) {
    row[mode] = {before:quality(),after:quality(),neutral_to_source:{px:0},
      continuity:{alerts:0,max_step:{px:0},max_second_difference:{px:0}}};
    history[mode]={vertical:[]};
  }
  const rest = Float32Array.from(vertices);
  const displayProtected = rigs.on.character_overrides.prevent_folds !== false;
  for (const {axis,column,angles,pose,world} of samples) {
    const {yaw,pitch}=angles;
    const neutral = axis==="yaw" && !yaw && !pitch;
    const points = {};
    for (const mode of modes) {
      const stats = row[mode], h = history[mode];
      const raw = deformPart(rigs[mode],part,world,pose,new Float32Array(vertices.length));
      measure(stats.before,part,raw,angles,inspectMesh);
      const corrected = displayProtected ? raw : raw.slice();
      protectMesh(part.mesh,corrected);
      measure(stats.after,part,corrected,angles,inspectMesh);
      points[mode]=raw; // in-place correction iff enabled in the actual workbench
      if (!column) h.horizontal={};
      continuity(stats.continuity,h.horizontal,raw,angles,axis,threshold);
      if (axis==="yaw") {
        continuity(stats.continuity,h.vertical[column]??={},raw,angles,"pitch",threshold);
        if (neutral) difference(raw,rest,stats.neutral_to_source,angles);
        if (!pitch && yaw===-25) h.left=raw;
        if (!pitch && yaw===25) stats.yaw_span=span(h.left,raw);
        if (!yaw && pitch===-16) h.up=raw;
        if (!yaw && pitch===16) stats.pitch_span=span(h.up,raw);
      }
    }
    difference(points.off,points.on,row.max_mode_delta,angles);
    if (neutral) difference(points.off,points.on,row.neutral_delta,angles);
  }
  return row;
}

function summarize(rows,mode) {
  const summary = {continuity_alerts:rows.reduce((s,r) => s+r[mode].continuity.alerts,0)};
  for (const stage of ["before","after"]) {
    const out = summary[stage]=quality();
    for (const item of rows) {
      const row = item[mode][stage];
      for (const key of ["non_finite","invalid_triangles","flipped","compressed","affected_samples"])
        out[key]+=row[key];
      if (row.minimum && (!out.minimum || row.minimum.ratio < out.minimum.ratio))
        out.minimum={part:item.part,...row.minimum};
    }
  }
  return summary;
}

async function audit(server,source) {
  const load = name => server.ssrLoadModule("/src/engine/"+name+".ts");
  const skin = await load("skinning"), constraints = await load("meshConstraints");
  const {faceEnabled} = await load("faceDeformers");
  const {headLayer} = await load("headTurn");
  const {refineFacePart} = await load("faceGeometry");
  const active=skin.resolveActiveParts(source).sort((a,b)=>a.z_index-b.z_index);
  const face=active.find(p => p.visible && p.id==="face_base");
  if (!face || !source.bones.some(b => b.id==="Head")) throw Error();
  const attached = new Set(["Head"]);
  for (const b of source.bones) if (attached.has(b.parent)) attached.add(b.id);
  const parts=active.filter(p => p.visible && (p.mesh.deform_mode==="face_cage" ||
    p.mesh.bone_ids.some(id=>attached.has(id)) || headLayer(p.id)));
  const overrides=source.character_overrides;
  const warnings=[];
  if (!faceEnabled(source)) warnings.push("The saved rig has face_deformers disabled. Both comparison modes enable it in memory because linked head turns require it.");
  const variant = enabled => ({...source,parts:active,character_overrides:{...overrides,
    face_deformers:{...overrides?.face_deformers,enabled:true},
    head_turn:{...overrides?.head_turn,enabled}}});
  const rigs={off:variant(false),on:variant(true)};
  const samples=makeSamples(source,skin.solveFK);
  const threshold=Math.max(.35,face.bounds[2]*.003);
  const rows=parts.map((p,i) => auditPart(p.mesh.deform_mode==="face_cage"
    ? refineFacePart(p) : p,i,rigs,samples,{...skin,...constraints},threshold));
  const off=summarize(rows,"off"), on=summarize(rows,"on");
  const neutral_max_px=Math.max(...rows.map(row => row.neutral_delta.px));
  const changed=rows.filter(row => row.max_mode_delta.px>neutralTolerance).map(row => row.part);
  if (!changed.length) warnings.push("No measured difference. Check the head-turn implementation, face depth and strength settings.");
  const protected_view=overrides?.prevent_folds!==false;
  const displayed=protected_view?on.after:on.before;
  // An unchanged switch must not quietly pass as proof of a working upgrade.
  const geometry_ok=rows.every(row=>!row.invalid_rest) && neutral_max_px<=neutralTolerance &&
    !on.before.non_finite && !on.after.non_finite && !displayed.invalid_triangles &&
    !displayed.flipped && !on.continuity_alerts;
  return {ok:geometry_ok && changed.length>0,geometry_ok,changed,neutral_max_px,protected_view,
    samples:samples.length,head_parts:rows.length,warnings,
    saved:{face_deformers:faceEnabled(source),head_turn:overrides?.head_turn?.enabled===true},
    triangle_tests_per_mode_per_stage:samples.length*rows.reduce((s,r)=>s+r.triangles,0),
    scope:"Visible open-eye head geometry only. No texture, occlusion or artistic verdict. One-based vertex and triangle indices.",
    sampling:"Degrees. Full yaw [-25,25] × pitch [-16,16] grid, tilted sweeps at ±14 roll and ±2 torso sway, then coupled roll/sway.",
    comparison:"Only head_turn.enabled changes. Neutral compares modes. Source displacement includes authored constant warps. Spans use displayed geometry.",
    counts:"Flipped includes collapse. Compressed is (0,0.1) signed area ratio. Affected samples count part-pose pairs.",
    continuity:{step_deg:1,second_difference_threshold_px:threshold,relative_threshold:.5,
      location:"The recorded pose is the end of the two-step interval."},
    off,on,rows};
}

const [task,output,extra] = process.argv.slice(2);
let stage="Usage: npm run audit:head -- <taskDir> [new.json]";
try {
  if (!task || extra || (output && !/\.json$/i.test(output))) throw Error();
  stage="Cannot read a Recipe A mesh rig";
  const rig=JSON.parse((await readFile(resolve(task,"export","mesh_rig.json"),"utf8")).replace(/^\uFEFF/,""));
  if (rig.schema!=="l2d_mesh_rig/2.0") throw Error();
  stage="Cannot load the workbench engine";
  const server=await createServer({root:fileURLToPath(new URL("..",import.meta.url)),
    configFile:false,appType:"custom",logLevel:"silent",server:{middlewareMode:true,hmr:false,watch:null},
    optimizeDeps:{noDiscovery:true}});
  try {
    stage="Cannot audit the head meshes. Verify a visible face base, head bones and valid topology";
    const report=await audit(server,rig);
    const json=JSON.stringify(report,null,2)+"\n";
    if (output) {
      stage="Specify a new writable JSON report. Existing files are never replaced";
      await writeFile(output,json,{flag:"wx"});
      const {ok,geometry_ok,samples,changed,neutral_max_px,warnings,off,on}=report;
      console.log(JSON.stringify({ok,geometry_ok,samples,changed,neutral_max_px,warnings,off,on}));
    } else process.stdout.write(json);
    if (!report.ok) process.exitCode=1;
  } finally { await server.close(); }
} catch {
  console.error(stage);
  process.exitCode=2;
}
