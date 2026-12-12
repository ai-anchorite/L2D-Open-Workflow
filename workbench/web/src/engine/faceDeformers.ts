import type {MeshRig, Pose, RigPart, Vec2} from "./types";
import type {Affine} from "./skinning";
import {profileAt,type FaceProfile} from "./faceProfiles";
import {headLayer, headProjection, layerOffset} from "./headTurn";

// Inputs and control point displacements are dimensionless. Only the last
// projection into the head's rest space and FK use canvas pixels.
export const regions={face:"全脸",eye_L:"左眼",eye_R:"右眼",brows:"双眉",mouth:"嘴部"};
export const drivers={constant:"常驻",left:"转向画面左侧",right:"转向画面右侧",up:"抬头",down:"低头",
  blinkL:"左眼闭合",blinkR:"右眼闭合",open:"张嘴",smile:"微笑",round:"圆唇"};
export type Region=keyof typeof regions;
export type Driver=keyof typeof drivers;
export type Warp={region:Region;driver:Driver;enabled:boolean;strength:number;points:Vec2[]};
export const defaults={volume:1,anchor:1,jaw:1,cheek:1,lids:1,gaze:1,brow:1,lips:1};
export type FaceRig=typeof defaults & {enabled:boolean;layers:Warp[]};
type Scene=MeshRig & {faceProfiles?:ReadonlyMap<string,FaceProfile>};
type Box=[number,number,number,number];
const clamp=(v:number,a=0,b=1)=>Math.min(b,Math.max(a,v));
const unit=(v:unknown,fallback:number,max=1)=>typeof v==="number" && Number.isFinite(v)?clamp(v,0,max):fallback;
const smooth=(v:number)=>{const t=clamp(v);return t*t*(3-2*t);};
export function faceEnabled(rig:MeshRig) {
  return (rig.character_overrides?.face_deformers as {enabled?:boolean}|undefined)?.enabled===true;
}

export function newWarp(region:Region="mouth",driver:Driver="constant"):Warp {
  return {region,driver,enabled:true,strength:1,points:Array.from({length:9},()=>[0,0])};
}
export function faceRig(rig:MeshRig):FaceRig {
  const raw=rig.character_overrides?.face_deformers as Partial<FaceRig>|undefined;
  const settings:FaceRig={...defaults,enabled:faceEnabled(rig),layers:[]};
  if(!raw) return settings;
  for(const key of Object.keys(defaults) as (keyof typeof defaults)[])
    settings[key]=unit(raw[key],1,key==="anchor"?1:1.5);
  if(Array.isArray(raw.layers)) for(const layer of raw.layers.slice(0,8)) {
    if(!layer || !Object.hasOwn(regions,layer.region) || !Object.hasOwn(drivers,layer.driver) ||
      !Array.isArray(layer.points) || layer.points.length!==9 ||
      !layer.points.every(p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite))) continue;
    settings.layers.push({region:layer.region,driver:layer.driver,enabled:layer.enabled!==false,
      strength:unit(layer.strength,1),points:layer.points.map(([x,y])=>[clamp(x,-.14,.14),clamp(y,-.14,.14)])});
  }
  return settings;
}
function eye(pose:Pose,side:string) {
  return clamp((side==="L"?pose.eyeOpenL:pose.eyeOpenR)??pose.eyeOpen,0,1.2);
}
export function driveValue(driver:Driver,pose:Pose,rig:MeshRig) {
  const yaw=pose.yaw*180/Math.PI/Math.max(1,rig.motion_params.head_yaw_max);
  const pitch=pose.pitch*180/Math.PI/Math.max(1,rig.motion_params.head_pitch_max);
  return clamp(({constant:1,left:-yaw,right:yaw,up:-pitch,down:pitch,
    blinkL:1-eye(pose,"L"),blinkR:1-eye(pose,"R"),open:pose.mouthOpen,smile:pose.mouthSmile,round:pose.mouthRound??0})[driver]);
}
function affects(region:Region,id:string) {
  return region==="face" || (region==="brows"?id.startsWith("brow_"):
    region==="mouth"?id==="mouth":id.startsWith(region+"_"));
}
export function regionBox(rig:MeshRig,region:Region):Box|undefined {
  const face=rig.parts.find(p=>p.id==="face_base");
  if(region==="face" && face) return face.bounds;
  const parts=rig.parts.filter(p=>p.mesh.deform_mode==="face_cage" && affects(region,p.id));
  if(!parts.length)return;
  const x=Math.min(...parts.map(p=>p.bounds[0])),y=Math.min(...parts.map(p=>p.bounds[1]));
  return [x,y,Math.max(...parts.map(p=>p.bounds[0]+p.bounds[2]))-x,
    Math.max(...parts.map(p=>p.bounds[1]+p.bounds[3]))-y];
}

// A C1-continuous interpolating lattice. At a knot, dragging a handle moves
// the skin by the full specified distance, including the middle control point.
export function warpPoint(x:number,y:number,box:Box,layer:Warp,drive:number):Vec2 {
  const [left,top,w,h]=box;
  const u=2*clamp((x-left)/w),v=2*clamp((y-top)/h);
  const i=Math.min(1,Math.floor(u)),j=Math.min(1,Math.floor(v)),a=smooth(u-i),b=smooth(v-j);
  const k=i+3*j,p=layer.points;
  function offset(d:number) {
    return ((1-b)*((1-a)*p[k][d]+a*p[k+1][d])+b*((1-a)*p[k+3][d]+a*p[k+4][d]))*drive*layer.strength;
  }
  return [x+w*offset(0),y+h*offset(1)];
}

export function faceVariantMix(part:RigPart,pose:Pose|undefined) {
  if(part.variants.closed) return pose ? 1-smooth((eye(pose,part.id.split("_")[1])-.08)/.26) : 0;
  return part.variants.open?smooth(((pose?.mouthOpen??0)-.025)/.16):0;
}

// All layers, including the sclera mask and its iris, use the same curved
// surface before the head bone. A bounded slope prevents foldover at the temples.
function surface(box:Box,settings:FaceRig,pose:Pose,rig:MeshRig,part:RigPart) {
  const [x,y,w,h]=box,cx=x+w*.5,cy=y+h*.54,r=w*.5;
  const yaw=clamp(pose.yaw,-.82,.82),pitch=clamp(pose.pitch,-.65,.65);
  // Limit shifts relative to the vertical room available for the jaw falloff.
  const depth=clamp(rig.motion_params.face_3d_depth*settings.volume,0,1.45);
  const pitchLimit=.42*h/w;
  const sx=clamp(depth*Math.sin(yaw),-.65,.65),sy=clamp(depth*Math.sin(pitch),-pitchLimit,pitchLimit);
  const dx=depth*(Math.cos(yaw*.72)-1),dy=depth*(Math.cos(pitch*.7)-1);
  const head=headProjection(rig,pose);
  const layer=headLayer(part.id)??"skin";
  const shift=head && layerOffset(head,layer,part);
  const jaw=clamp(pose.mouthOpen)*settings.jaw;
  const smile=clamp(pose.mouthSmile,-1,1)*settings.cheek;
  return (px:number,py:number):Vec2=>{
    const u=(px-cx)/r,v=(py-cy)/(h*.5),u2=u*u,v2=v*v;
    const z=.14+.46/(1+1.24*u2+.52*v2);
    const chin=smooth((v-.22)/.65)/(1+u2*3);
    const cheek=Math.exp(-5*(Math.abs(u)-.53)**2-6*(v-.34)**2);
    if(shift){
      const [dx,dy]=shift(px,py);
      return [px+dx+r*.013*smile*cheek*u,py+dy+r*(.034*jaw*chin-.026*smile*cheek)];
    }
    // Keep the lower silhouette over its painted neck contact. Use the
    // lip pivot for the whole mouth so the seam falloff never shears a vowel.
    const level=part.id==="mouth"?(part.pivot[1]-cy)/(h*.5):v;
    const follow=1-settings.anchor*smooth((level-.29)/.44);
    const xShift=(px-cx)*dx+r*sx*z;
    const yShift=(py-cy)*dy+r*(sy*z*.8-.06*sx*sy*u);
    return [px+xShift*follow+r*.013*smile*cheek*u,
      py+yShift*follow+r*(.034*jaw*chin-.026*smile*cheek)];
  };
}

function profileY(p:FaceProfile|undefined,box:Box,x:number,fallback:number) {
  return p?box[1]+box[3]*profileAt(p,(x-box[0])/box[2]).center:fallback;
}
function makeLocal(rig:Scene,part:RigPart,pose:Pose,s:FaceRig) {
  const id=part.id,[px,py]=part.pivot,[,,w,h]=part.bounds;
  const profiles=rig.faceProfiles;
  const side=id.split("_")[1];
  if(id.startsWith("eye_")) {
    const sclera=rig.parts.find(p=>p.id==="eye_"+side+"_sclera");
    const lash=rig.parts.find(p=>p.id==="eye_"+side+"_lashes");
    if(sclera) {
      const [ex,ey,ew,eh]=sclera.bounds;
      const mask=profiles?.get(sclera.file);
      const [l,t,r,b]=mask?.bounds??[.14,.22,.86,.78];
      const mx=ex+ew*(l+r)/2,my=ey+eh*(t+b)/2,width=(r-l)*ew,height=(b-t)*eh;
      const lashBox=lash?.bounds??sclera.bounds;
      const base=lash && profiles?.get(lash.file);
      const finalLine=lash?.variants.closed?profiles?.get(lash.variants.closed):undefined;
      // A combined upper/lower stroke has ink near both edges of the eye
      // in the middle columns. Give that art the same vertical scale as the mask.
      const combined=base && mask && [-.18,0,.18].filter(offset=>{
        const x=mx+offset*width;
        const line=profileAt(base,(x-lashBox[0])/lashBox[2]);
        const slit=profileAt(mask,(x-ex)/ew);
        const top=lashBox[1]+line.top*lashBox[3],bottom=lashBox[1]+line.bottom*lashBox[3];
        return top<=ey+slit.top*eh+.1*height && bottom>=ey+slit.bottom*eh-.1*height;
      }).length>=2;
      // Some rigs name a second open lash texture "closed". Only accept
      // its position when the authored closure actually reaches the eyelid.
      const actual=!!finalLine && profileY(finalLine,lashBox,mx,my)>my-height*.16;
      const variant=!!part.variants.closed && part.file===part.variants.closed;
      const open=eye(pose,side),scale=Math.max(.035,open);
      const iris=id.endsWith("_iris"),lashes=id.endsWith("_lashes");
      return (x:number,y:number):Vec2=>{
        if(iris) {
          // Clip the round iris against the moving mask, never flatten it.
          return [x+clamp(pose.gazeX,-1,1)*width*.14*s.gaze,
            y+clamp(pose.gazeY,-1,1)*height*.12*s.gaze];
        }
        const u=clamp(2*(x-mx)/width,-1,1);
        const center=profileY(mask,sclera.bounds,x,my);
        const goal=actual?profileY(finalLine,lashBox,x,my):my+height*(.20-.16*u*u);
        const line=center+(goal-center)*s.lids;
        if(lashes) {
          const start=profileY(base,lashBox,x,my-height*.46);
          const origin=variant?profileY(finalLine,lashBox,x,goal):start;
          const dest=line+(start-line)*open;
          const thickness=variant?1:combined?scale:clamp(.42+.58*open,.4,1.1);
          return [x,dest+(y-origin)*thickness];
        }
        return [x,line+(y-line)*scale];
      };
    }
  }
  if(id.startsWith("brow_")) {
    const angle=clamp(pose.browAngle,-1,1)*s.brow*(id.endsWith("_L")?1:-1)*Math.PI/15;
    const c=Math.cos(angle),n=Math.sin(angle);
    const lift=clamp(pose.browY,-1,1)*s.brow*h;
    return (x:number,y:number):Vec2=>[px+c*(x-px)-n*(y-py),
      py+n*(x-px)+c*(y-py)-lift*(.26+.07*Math.cos((x-px)*Math.PI/w))];
  }
  if(id==="mouth") {
    const angle=(part.lip_tilt_deg||0)*Math.PI/180,c=Math.cos(angle),n=Math.sin(angle);
    const open=clamp(pose.mouthOpen),smile=clamp(pose.mouthSmile,-1,1)*s.lips;
    const round=clamp(pose.mouthRound??0,-1,1)*s.lips;
    const variant=part.variants.open && part.file===part.variants.open;
    const width=1+.10*smile-.34*round-.035*open;
    const height=variant ? (.11+.94*open)*(1+.12*round) : 1;
    // Match the resting lip line at the start of the open variant. Fallback
    // art without an open interior can only stretch the existing stroke.
    const base=rig.parts.find(p=>p.id==="mouth");
    const center=base && profiles?.get(base.file);
    const baseline=profileY(center,part.bounds,px,py);
    const yOffset=variant?(baseline-py)*(1-smooth(open/.34)):0;
    return (x:number,y:number):Vec2=>{
      const u=(x-px)*c+(y-py)*n, v=-(x-px)*n+(y-py)*c;
      const corner=smooth(Math.abs(u)/(w*.37));
      const stretch=!part.variants.open ? Math.max(0,v)*open*.5 : 0;
      const du=u*width,dv=v*height+yOffset+stretch-smile*h*.14*corner;
      return [px+c*du-n*dv,py+n*du+c*dv];
    };
  }
  return (x:number,y:number):Vec2=>[x,y];
}

export function deformFaceStack(rig:Scene,part:RigPart,head:Affine,pose:Pose,out:Float32Array|Float64Array) {
  const box=regionBox(rig,"face");
  if(!box || !box[2] || !box[3])return false;
  const settings=faceRig(rig);
  const local=makeLocal(rig,part,pose,settings);
  const project=surface(box,settings,pose,rig,part);
  const active=settings.layers.filter(l=>l.enabled&&l.strength&&affects(l.region,part.id))
    .map(layer=>({layer,box:regionBox(rig,layer.region)!,drive:driveValue(layer.driver,pose,rig)}))
    .filter(l=>l.box&&l.drive);
  const p=part.mesh.vertices;
  for(let i=0;i<p.length;i+=2) {
    let [x,y]=local(p[i],p[i+1]);
    for(const layer of active) [x,y]=warpPoint(x,y,layer.box,layer.layer,layer.drive);
    [x,y]=project(x,y);
    out[i]=head.a*x+head.c*y+head.tx;
    out[i+1]=head.b*x+head.d*y+head.ty;
  }
  return true;
}
