import type { MeshRig, Pose } from "./types";
import type { Gap } from "./alphaGaps";
import { inspectMesh, protectMesh } from "./meshConstraints";
import { solveFK, resolveActiveParts, deformPart } from "./skinning";
import { expressionOffsets, faceControls } from "./faceSettings";
import { performances } from "./performances";
import { PhysicsRuntime, type PhysicsInput } from "./physics";

export type Sample = { partId: string; triangle: number; pose: Pose; seconds: number; ratio: number; label: string };
export type Inspection = { sample: Sample; corrected: boolean; highlight: boolean; gaps?: Gap[] };
export interface AuditRow {
  label: string; frames: number; before: number; after: number;
  compressed: number; remaining: number; invalid: number;
  parts: string[]; worst?: Sample;
}

const hz = 60;
const scenarios = [
  {label: "转头与侧倾", duration: 3, id: null},
  {label: "抬头与低头", duration: 3, id: null},
  ...performances,
];

function inputAt(rig: MeshRig, index: number, t: number): PhysicsInput {
  const input = {faceControls: faceControls(rig), overrides: expressionOffsets(rig)};
  const id = scenarios[index].id;
  if (id) return {...input, performance: {id, time:t}};
  const phase = Math.sin(Math.PI * 2 * t / scenarios[index].duration);
  const p = rig.motion_params, angle = phase * Math.PI/180;
  if (index === 0) return {...input, yaw: angle*p.head_yaw_max, roll: angle*p.head_roll_max, gazeX: phase};
  return {...input, pitch: angle*p.head_pitch_max, gazeY: phase};
}

// One shared physics stream for the whole-rig audit and paired mesh previews.
export function* portraitFrames(rig:MeshRig) {
  const total = scenarios.reduce((n,s)=>n+Math.ceil(s.duration*hz),0);
  let done=0;
  for(const [index,scenario] of scenarios.entries()) {
    const physics=new PhysicsRuntime(rig,()=>.5);
    const frames=Math.ceil(scenario.duration*hz);
    for(let frame=1;frame<=frames;frame++) {
      const seconds=frame/hz;
      const pose=physics.update(1/hz,inputAt(rig,index,seconds));
      yield {label:scenario.label,first:frame===1,frames,seconds,pose,world:solveFK(rig,pose.bones),progress:++done/total};
    }
  }
}

// One yield per frame lets the editor time-slice large rigs and cancel on edit.
export function* scanDeformation(rig: MeshRig) {
  const effective = {...rig, parts:resolveActiveParts(rig)};
  const parts = effective.parts.filter(p => p.visible && p.mesh.deform_mode === "lbs");
  const buffers = parts.map(p=>new Float32Array(p.mesh.vertices.length));
  const result: AuditRow[] = [];
  for (const {first,label,frames,seconds,pose,world,progress} of portraitFrames(rig)) {
    if(first) result.push({label,frames,before:0,after:0,compressed:0,remaining:0,invalid:0,parts:[]});
    const row=result[result.length-1];
    let flipped = false, residual = false, compressed = false, remaining = false;
    for (let i=0; i<parts.length; i++) {
      const part = parts[i], mesh = part.mesh;
      const points = deformPart(effective, part, world, pose, buffers[i]);
      const raw = inspectMesh(mesh,points);
      row.invalid += raw.invalid;
      if (raw.triangle >= 0 && (!row.worst || raw.minimum < row.worst.ratio)) row.worst = {
        partId:part.id, triangle:raw.triangle, pose, seconds, ratio:raw.minimum, label,
      };
      if (raw.flipped || raw.compressed) {
        if (!row.parts.includes(part.id)) row.parts.push(part.id);
        flipped ||= raw.flipped > 0;
        compressed ||= raw.compressed > 0;
      }
      if (raw.minimum < .18) {
        protectMesh(mesh,points);
        const solved = inspectMesh(mesh,points);
        residual ||= solved.flipped > 0;
        remaining ||= solved.compressed > 0;
        row.invalid += solved.invalid;
      }
    }
    row.before += +flipped;
    row.after += +residual;
    row.compressed += +compressed;
    row.remaining += +remaining;
    yield progress;
  }
  return result;
}
