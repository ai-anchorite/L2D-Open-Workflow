import type {Mesh,MeshRig} from "./types";
import type {RigProject} from "./rigTypes";
import {evaluateClip,solveRig} from "./rigKinematics";
import {poseMesh} from "./rigMesh";
import {inspectMesh} from "./meshConstraints";
import {portraitFrames} from "./deformationAudit";
import {deformPart,resolveActiveParts} from "./skinning";

type MotionFrame={label:string;seconds:number;progress:number;points:Float32Array[]};
type Score={flips:number;compression:number};
export type Comparison={
  frames:number; original:Score; candidate:Score;
  worst?:{label:string;seconds:number;minimum:number;points:Float32Array[]};
};

// Compare both surfaces before area projection. One pose per pair avoids
// conflating the effects of simulation timing with changes in the skin.
function* poses(project:MeshRig|RigProject,partId:string,meshes:Mesh[]):Generator<MotionFrame> {
  if("clips" in project) {
    const clips=Object.values(project.clips).map(clip=>{
      const times=new Set<number>([0,clip.duration]);
      for(let f=1;f<Math.ceil(clip.duration*clip.fps);f++) times.add(f/clip.fps);
      for(const track of Object.values(clip.tracks))
        for(const channel of [track.rotation,track.position,track.stretch])
          for(const key of channel??[]) times.add(key.t);
      return {clip,times:[...times].sort((a,b)=>a-b)};
    });
    const total=clips.reduce((sum,c)=>sum+c.times.length,0);
    let done=0;
    for(const {clip,times} of clips) for(const seconds of times) {
      const fk=solveRig(project,evaluateClip(project,clip,seconds));
      yield {label:clip.name,seconds,progress:++done/total,points:meshes.map(m=>poseMesh(m,fk.skinDelta))};
    }
  } else {
    const rig={...project,parts:resolveActiveParts(project)};
    const part=rig.parts.find(p=>p.id===partId);
    if(!part) throw Error("找不到需要检查的部件");
    const pair=meshes.map(mesh=>({...part,mesh}));
    const buffers=meshes.map(m=>new Float32Array(m.vertices.length));
    for(const {label,seconds,pose,world,progress} of portraitFrames(project)) {
      const points=pair.map((p,i)=>deformPart(rig,p,world,pose,buffers[i]));
      yield {label,seconds,progress,points};
    }
  }
}

export function* compareMotion(project:MeshRig|RigProject,partId:string,source:Mesh,candidate:Mesh):Generator<number,Comparison> {
  const meshes=[source,candidate];
  const scores=meshes.map(()=>({flips:0,compression:0}));
  const result:Comparison={frames:0,original:scores[0],candidate:scores[1]};
  for(const {label,seconds,points,progress} of poses(project,partId,meshes)) {
    result.frames++;
    for(const [i,mesh] of meshes.entries()) {
      const {flipped,compressed,invalid,minimum}=inspectMesh(mesh,points[i]);
      if(invalid) throw Error("网格中有无效三角形");
      if(flipped) scores[i].flips++;
      if(compressed) scores[i].compression++;
      if(i===1 && (!result.worst || minimum<result.worst.minimum))
        result.worst={label,seconds,minimum,points:points.map(p=>p.slice())};
    }
    yield progress;
  }
  if(!result.frames) throw Error("当前没有可检查的动作");
  return result;
}
