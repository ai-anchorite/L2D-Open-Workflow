import {describe,expect,it} from "vitest";
import {faceRig,faceVariantMix,newWarp,warpPoint,driveValue,defaults} from "./faceDeformers";
import {deformPart} from "./skinning";
import type {MeshRig,Pose,RigPart,Vec2} from "./types";

const neutral:Pose={bones:{},eyeOpen:1,yaw:0,pitch:0,roll:0,gazeX:0,gazeY:0,
  browAngle:0,browY:0,mouthOpen:0,mouthSmile:0,mouthRound:0};
function part(id:string,vertices:number[]):RigPart {
  return {id,file:id+".png",bounds:[0,0,100,100],pivot:[50,50],lip_tilt_deg:0,parallax:[0,0],
    variants:{},mesh:{deform_mode:"face_cage",vertices}} as unknown as RigPart;
}
function fixture() {
  const face=part("face_base",[0,0,50,50,50,95]);
  const iris=part("eye_L_iris",[42,38,42,62]),sclera=part("eye_L_sclera",[20,30,80,70]);
  const mouth=part("mouth",[30,50,50,50,70,50]);
  mouth.variants.open="open.png";
  const rig={parts:[face,iris,sclera,mouth],character_overrides:{face_deformers:{enabled:true}},
    motion_params:{face_3d_depth:1,head_yaw_max:15,head_pitch_max:10}} as unknown as MeshRig;
  const run=(p:RigPart,patch:Partial<Pose>={})=>[...deformPart(rig,p,new Map(),{...neutral,...patch})];
  return {rig,face,iris,sclera,mouth,run};
}

describe("face deformation stack",()=>{
  it("keeps neutral geometry untouched, masks a full-height iris, and seats the chin",()=>{
    const {face,iris,sclera,mouth,run}=fixture();
    for(const p of [face,iris,sclera,mouth])expect(run(p)).toEqual(p.mesh.vertices);
    expect(run(iris,{eyeOpenL:.25})).toEqual(iris.mesh.vertices);
    const lid=run(sclera,{eyeOpenL:.25});
    expect(lid[3]-lid[1]).toBeCloseTo(10);
    const side=run(face,{yaw:.4});
    expect(side[2]).toBeGreaterThan(55);
    expect(side[4]).toBeCloseTo(50);
    expect(run(face,{mouthOpen:1})[5]).toBeGreaterThan(95);
  });
  it("rounds the open interior and raises the corners without moving a closed lip center",()=>{
    const {rig,mouth,run}=fixture();
    // Check the local lip curve separately from the regional cheek lift.
    rig.character_overrides.face_deformers={enabled:true,cheek:0};
    const smile=run(mouth,{mouthSmile:1});
    expect(smile[1]).toBeLessThan(smile[3]);expect(smile[3]).toBe(50);
    const round=run(mouth,{mouthRound:1}),wide=run(mouth,{mouthRound:-1});
    expect(round[4]-round[0]).toBeLessThan(wide[4]-wide[0]);
    expect(faceVariantMix(mouth,neutral)).toBe(0);
    expect(faceVariantMix(mouth,{...neutral,mouthOpen:1})).toBe(1);
    expect(faceVariantMix(mouth,{...neutral,mouthOpen:.1})).toBeGreaterThan(0);
  });
  it("isolates regions, composes in order, and releases zero-weight drivers",()=>{
    const {rig,iris,mouth,run}=fixture();
    const first=newWarp(),second=newWarp("mouth","right");
    first.points[4]=[.14,0];second.points[4]=[0,.14];
    rig.motion_params.face_3d_depth=0;
    const settings={...defaults,enabled:true,layers:[first,second]};
    rig.character_overrides.face_deformers=settings;
    const pose={yaw:Math.PI/12};
    expect(driveValue("right",{...neutral,...pose},rig)).toBeCloseTo(1,12);
    expect(run(iris,pose)).toEqual(iris.mesh.vertices);
    expect(run(mouth)[3]).toBeCloseTo(50);
    const forwards=run(mouth,pose);
    expect(forwards[2]).toBeCloseTo(64);
    expect(forwards[3]).toBeGreaterThan(50);
    settings.layers.reverse();
    expect(run(mouth,pose)).not.toEqual(forwards);
    first.enabled=false;
    expect(run(mouth,pose)[2]).toBeCloseTo(50);
  });
  it("keeps editor handles in normalized coordinates and bounds malformed input",()=>{
    const l=newWarp();l.points[4]=[.1,-.05];
    expect(warpPoint(20,40,[10,20,20,40],l,1)).toEqual([22,38]);
    const {rig}=fixture();
    const raw={enabled:true,layers:[{...l,driver:"unknown"},{...l,points:[[NaN,2]]},l],jaw:Infinity,gaze:50};
    rig.character_overrides.face_deformers=raw;
    const cfg=faceRig(rig);
    expect(cfg.jaw).toBe(1);expect(cfg.gaze).toBe(1.5);expect(cfg.layers).toHaveLength(1);
    const center:Vec2=cfg.layers[0].points[4];center[0]=0;expect(l.points[4][0]).toBe(.1);
  });
});
