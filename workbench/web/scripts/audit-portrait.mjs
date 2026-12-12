import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createServer } from "vite";

// Load the same TypeScript implementation as the renderer. No HTTP listener or project writes.
const preview=process.argv[2]==="--mesh";
const [task, output, density="1"] = process.argv.slice(preview?3:2);
if (!task) throw Error("Usage: npm run audit:portrait -- <task-directory> [new-report.json]");
const rig = JSON.parse((await readFile(resolve(task,"export","mesh_rig.json"), "utf8")).replace(/^\uFEFF/,""));
if (rig.schema !== "l2d_mesh_rig/2.0") throw Error("Expected a Recipe A mesh rig");
const server = await createServer({configFile:false, appType:"custom", logLevel:"silent",
  server:{middlewareMode:true, hmr:false, watch:null}, optimizeDeps:{noDiscovery:true}});
try {
  const {scanDeformation} = await server.ssrLoadModule("/src/engine/deformationAudit.ts");
  const {resolveActiveParts} = await server.ssrLoadModule("/src/engine/skinning.ts");
  const parts = resolveActiveParts(rig).filter(p=>p.visible && p.mesh.deform_mode==="lbs");
  const count = parts.length;
  if (!count) throw Error("No visible LBS meshes to audit");
  function measure() {
    const scan = scanDeformation(rig);
    let step = scan.next();
    while (!step.done) step = scan.next();
    const rows = step.value.map(({worst,...metrics})=>({...metrics, minimum:worst && {
      part:worst.partId, triangle:worst.triangle+1, seconds:worst.seconds, signed_area_ratio:worst.ratio,
    }}));
    const totals = Object.fromEntries(["frames","before","after","compressed","remaining","invalid"]
      .map(key=>[key,rows.reduce((sum,row)=>sum+row[key],0)]));
    return {totals,rows};
  }
  let comparison;
  if(preview) {
    const {remeshPreview}=await import("./remesh-preview.mjs");
    const original=measure();
    const layers=await remeshPreview(server,task,rig,parts,Number(density));
    comparison={density:Number(density),layers,original};
  }
  const {totals,rows}=measure();
  const report = {visible_lbs_parts:count, runtime_prevention:rig.character_overrides?.prevent_folds!==false,
    scope:"Geometry only. Review occlusion, texture seams, face and shader deformation in the workbench.", totals, rows};
  if(comparison) {
    report.remesh=comparison;
    const rawRegression=totals.before>comparison.original.totals.before || totals.compressed>comparison.original.totals.compressed;
    if(rawRegression) console.warn("Uncorrected flips or compression increased. Review affected layers before applying.");
    if(comparison.layers.some(row=>row.candidate.missed) || totals.remaining) process.exitCode=1;
  }
  const json = JSON.stringify(report,null,2)+"\n";
  if (output) {
    await writeFile(output,json,{flag:"wx"});
    if(comparison) console.log("Original",JSON.stringify(comparison.original.totals));
    console.log(JSON.stringify(totals));
  } else process.stdout.write(json);
  if (totals.after || totals.invalid) process.exitCode=1;
} finally {
  await server.close();
}
