import {describe,it,expect} from "vitest"
import type {MeshRig,Pose,RigPart,Vec2} from "./types"
import {headTurn,headProjection,headFrame,headLayer,layerOffset,linkedHead} from "./headTurn"
import {deformPart,solveFK} from "./skinning"
import {PhysicsRuntime} from "./physics"

function part(id:string,pivot:Vec2,bone="Head",face=false){
  const [x,y]=pivot
  return {id,pivot,parallax:[0,0],variants:{},bounds:[0,0,200,200],mesh:{
    deform_mode:face?"face_cage":"lbs",vertices:[x,y,x+6,y+20],skin_indices:Array(8).fill(0),
    skin_weights:[1,0,0,0,1,0,0,0],bone_ids:[bone]
  }} as unknown as RigPart
}
function sample(){
  const ear=part("earring_L",[180,108],"Earring_L")
  const base=part("face_base",[180,108],"Head",true)
  const front=part("hair_bangs",[70,80])
  const back=part("back_hair",[70,80])
  const rig={character_overrides:{face_deformers:{enabled:true},head_turn:{enabled:true}},
    parts:[base,part("eye_R_sclera",[64,120],"Head",true),part("eye_L_sclera",[136,90],"Head",true),front,back,ear],
    bones:[{id:"Head",head:[100,190],tail:[100,30]},
      {id:"Earring_L",head:ear.pivot,tail:[180,172],parent:"Head",role:"earring"}],
    physics_chains:[{id:"earring_L",bone_ids:["Earring_L"],stiffness:28,damping:4,reaction:1,max_angle_deg:22,gravity_bias:0,wind_scale:0}],
    motion_params:{face_3d_depth:1,head_yaw_max:22,head_pitch_max:14,head_roll_max:12,
      auto_breath:false,waist_wave_enabled:false,hair_sway:1,wind_strength:0,wind_angle_deg:0,
      cloth_sway:1,mouse_follow:true},
  } as unknown as MeshRig
  const pose:Pose={bones:{},yaw:.32,pitch:.1,roll:0,gazeX:0,gazeY:0,eyeOpen:1,
    mouthOpen:0,mouthSmile:0,browAngle:0,browY:0}
  return {rig,ear,base,front,back,pose}
}

describe("linked head turn",()=>{
  it("is opt-in, validates control ranges and uses the rest eye line",()=>{
    const {rig,pose}=sample()
    expect(headFrame(rig,1)!.s).toBeCloseTo(-30/78)
    rig.parts[2].pivot=[64,120]
    expect(headFrame(rig,1)!.s).toBe(0)
    rig.character_overrides.head_turn={ears:Infinity,tilt:2,back:-1,side:3}
    expect(headTurn(rig)).toMatchObject({enabled:false,ears:1,tilt:1,back:0,side:1.5})
    expect(headProjection(rig,pose)).toBeUndefined()
    rig.character_overrides={head_turn:{enabled:true}}
    expect(linkedHead(rig)).toBe(false)
  })
  it("preserves neutral positions, follows the socket in FK, keeps jewellery rigid",()=>{
    const {rig,ear,base,front,back,pose}=sample()
    for(const p of [ear,base,front,back]){
      expect([...deformPart(rig,p,solveFK(rig),{...pose,yaw:0,pitch:0})]).toEqual(p.mesh.vertices)
    }
    const world=solveFK(rig,{Head:{dx:8,dy:3,rotation:.22},Earring_L:{dx:0,dy:0,rotation:-.13}})
    const a=deformPart(rig,ear,world,pose), b=deformPart(rig,base,world,pose)
    expect(a[0]).toBeCloseTo(b[0],8);expect(a[1]).toBeCloseTo(b[1],8)
    expect(Math.hypot(a[2]-a[0],a[3]-a[1])).toBeCloseTo(Math.hypot(6,20),8)
  })
  it("shares front roots, allows rear parallax and releases tips at the shoulder",()=>{
    const {rig,pose,front}=sample()
    const shift=headProjection(rig,pose)!
    expect(shift("side",70,80)).toEqual(shift("bangs",70,80))
    expect(shift("bangs",70,80)[0]).toBeGreaterThan(0)
    expect(shift("back",70,80)[0]).toBeLessThan(0)
    expect(Math.hypot(...shift("side",180,380))).toBe(0)
    expect(headLayer("head_fin_R")).toBe("ear")
    const pin=layerOffset(shift,"pin",front)
    expect(pin(5,10)).toEqual(pin(80,90))
    expect(headProjection(rig,{...pose,yaw:30,pitch:-22})!("skin",90,100).every(Number.isFinite)).toBe(true)
  })
  it("gives a swinging attachment angular momentum without applying translation twice",()=>{
    const {rig,pose}=sample()
    const runtime=new PhysicsRuntime(rig,()=>.5)
    const swing=runtime.update(.15,{headPreview:t=>({...pose,yaw:2*t*t})})
    const ear=swing.bones.Earring_L
    expect(Math.abs(ear.rotation)).toBeGreaterThan(.00001)
    expect([ear.dx,ear.dy]).toEqual([0,0])
    rig.character_overrides.head_turn={enabled:false}
    const off=new PhysicsRuntime(rig,()=>.5).update(.15,{headPreview:t=>({...pose,yaw:2*t*t})})
    expect(off.bones.Earring_L.rotation).toBeCloseTo(0)
  })
  it("bounds combined pointer and grab inputs by the calibrated range",()=>{
    const {rig}=sample()
    const sim=new PhysicsRuntime(rig,()=>.5)
    const response=sim.update(.25,{pointerX:1,pointerY:1,grab:{boneId:"Head",dx:300,dy:300}})
    expect(response.yaw).toBeCloseTo(22*Math.PI/180)
    expect(response.pitch).toBeCloseTo(14*Math.PI/180)
  })
})
