import {expect,it} from "vitest";
import {compareMotion} from "./compareMotion";
import type {RigBone,RigProject} from "./rigTypes";
import type {Mesh} from "./types";

function bone(id:string,parent=""):RigBone {
  return {id,parent,part_id:"part",local_pos:[0,0],local_rot_deg:0,local_scale:[1,1],
    pivot_canvas:[0,0],tip_canvas:[1,0],length:1,rest_angle_deg:0,helper:false,custom:false};
}

it("compares the same authored sub-frame pose and retains the two surfaces at the worst instant",()=>{
  const rig:RigProject={schema:"l2d_rig_project/1.0",asset_id:"test",canvas_size:[8,8],root_canvas:[0,0],default_scale:1,
    parts:[],bones:[bone("base"),bone("leaf","base")],
    clips:{test:{name:"test",loop:false,duration:1,fps:2,tracks:{leaf:{position:[
      {t:0,v:[0,0],ease:"step"},{t:.25,v:[0,-2],ease:"step"},{t:.5,v:[0,0],ease:"step"}]}}}}};
  const original:Mesh={deform_mode:"lbs",bone_ids:["base","leaf"],triangles:[0,1,2],
    vertices:[0,0,1,0,0,1],uvs:[0,0,1,0,0,1],
    skin_indices:Array(12).fill(0),skin_weights:[1,0,0,0,1,0,0,0,1,0,0,0]};
  const candidate=structuredClone(original);
  candidate.skin_indices[8]=1;
  const snapshot=structuredClone({rig,original,candidate});
  const job=compareMotion(rig,"part",original,candidate);
  let step=job.next();
  while(!step.done) step=job.next();
  expect(step.value).toMatchObject({frames:4,original:{flips:0},candidate:{flips:1},worst:{seconds:.25,minimum:-1}});
  expect(step.value.worst!.points.map(p=>p[5])).toEqual([1,-1]);
  expect({rig,original,candidate}).toEqual(snapshot);
});
