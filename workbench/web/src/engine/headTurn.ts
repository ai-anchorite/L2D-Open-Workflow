import type {MeshRig,Pose,RigPart,Vec2} from "./types"

/** All distances are normalized against this rig's face. Angles are in radians. */
export const headDefaults={contour:1,ears:1,fringe:1,side:1,back:1,tilt:1}
export type HeadTurn=typeof headDefaults & {enabled:boolean}
const clamp=(x:number,lo:number,hi:number)=>Math.min(hi,Math.max(lo,x))
function number(v:unknown,fallback:number,limit=1.5){
  return typeof v==="number" && Number.isFinite(v)?clamp(v,0,limit):fallback
}
export function headTurn(rig:MeshRig):HeadTurn {
  const raw=rig.character_overrides?.head_turn as Partial<HeadTurn>|undefined
  const value={...headDefaults,enabled:raw?.enabled===true}
  for(const key of Object.keys(headDefaults) as (keyof typeof headDefaults)[])
    value[key]=number(raw?.[key],headDefaults[key],key==="tilt"?1:1.5)
  return value
}

type Face={enabled?:boolean;volume?:number;anchor?:number}
export function linkedHead(rig:MeshRig){
  return (rig.character_overrides?.head_turn as Partial<HeadTurn>|undefined)?.enabled===true &&
    (rig.character_overrides?.face_deformers as Face|undefined)?.enabled===true
}

export type Layer="skin"|"bangs"|"side"|"back"|"ear"|"pin"|"mount"
export function headLayer(id:string):Layer|undefined {
  if(id==="hair_bangs")return "bangs"
  if(id.startsWith("hair_side_"))return "side"
  if(id==="back_hair")return "back"
  if(/^(earring|ear|head_fin)_/.test(id))return "ear"
  if(/^(hairpin|headband)(_|$)/.test(id))return "pin"
}

/** Eye-line in rest space. Ignore coincident, off-face or implausibly steep landmarks. */
export function headFrame(rig:MeshRig,tilt:number) {
  const face=rig.parts.find(p=>p.id==="face_base")
  if(!face)return
  const [x,y,w,h]=face.bounds
  if(!(w>0 && h>0))return
  let cx=x+w*.5,cy=y+h*.55,angle=0
  const eyes=rig.parts.filter(p=>/^eye_[LR]_sclera$/.test(p.id))
    .map(p=>p.pivot).filter(p=>p && p[0]>x && p[0]<x+w && p[1]>y && p[1]<y+h)
    .sort((a,b)=>a[0]-b[0])
  if(eyes.length===2) {
    const [a,b]=eyes,dx=b[0]-a[0],dy=b[1]-a[1]
    if(dx>w*.18 && dx<w*.8 && Math.abs(dy)<dx*.88){
      angle=Math.atan2(dy,dx)*tilt
      cx=clamp((a[0]+b[0])/2,x+w*.38,x+w*.62)
      cy=clamp((a[1]+b[1])/2,y+h*.42,y+h*.64)
    }
  }
  return {cx,cy,rx:w*.5,ry:h*.5,c:Math.cos(angle),s:Math.sin(angle)}
}

function ramp(v:number,low:number,high:number){
  const t=clamp((v-low)/(high-low),0,1)
  return t*t*(3-2*t)
}
// Linear in the authored range, smoothly compress additional drag near profile.
function limited(v:number,onset:number,limit:number){
  if(!Number.isFinite(v))return 0
  const x=Math.abs(v)
  return x<=onset?v:Math.sign(v)*(onset+(limit-onset)*Math.tanh((x-onset)/(limit-onset)))
}

export type Projection = (layer:Layer,x:number,y:number)=>Vec2
/** Rotate relative to the original portrait, then return displacements in its
 * rest space. Skinning rotates these vectors once, without translating twice. */
export function headProjection(rig:MeshRig,pose:Pose|undefined):Projection|undefined {
  if(!pose || !linkedHead(rig) || (!pose.yaw && !pose.pitch))return
  const cfg=headTurn(rig)
  const frame=headFrame(rig,cfg.tilt)
  if(!frame)return
  const {cx,cy,rx,ry,c,s}=frame
  const face=rig.character_overrides.face_deformers as Face
  const depth=number(rig.motion_params.face_3d_depth,1)*number(face.volume,1)
  const anchor=number(face.anchor,1,1)
  // Convert screen-directed controls to the portrait's tilted axes.
  const yaw=limited((pose.yaw*c+pose.pitch*s)*depth,.30,.49)
  const pitch=limited((pose.pitch*c-pose.yaw*s)*depth,.20,.36)
  const sy=Math.sin(yaw),sp=Math.sin(pitch),cyaw=Math.cos(yaw),cp=Math.cos(pitch)
  // Shallow relief of the cheeks and forehead. The ear plane recedes gradually
  // past the temples. Forelocks and side roots share the same front surface.
  return (layer,x,y)=>{
    const u=((x-cx)*c+(y-cy)*s)/rx, v=(-(x-cx)*s+(y-cy)*c)/ry
    const u2=u*u,v2=v*v
    const relief=(.60+.105*cfg.contour)*Math.exp(-(.34+.41*cfg.contour)*u2-.42*v2)
    const cheek=relief-.15*cfg.ears*(1-Math.exp(-1.58*u2))
    let z:number,follow=1
    if(layer==="back" || layer==="bangs" || layer==="pin" || layer==="side"){
      const temple=ramp(Math.abs(u),.49,.91)*(1-ramp(Math.abs(v),.34,.89))
      const forelock=.80*Math.exp(-.76*u2-.46*(v+.08)**2)
      z=forelock+(cheek-forelock)*temple
      const side=layer==="side"
      const root=ramp((y-cy)/ry,.23,1.23)
      const attached=side?cfg.side:cfg.fringe
      follow=(attached+(1-attached)*temple)*(1-(side?1:.82)*root)
      follow*=1-ramp(Math.abs(u),1.16,2.15)
      if(layer==="back"){
        // A cropped rear lock can start right at the temple or above it.
        // Keep this seam on the front surface. Release the rest in depth.
        const seam=ramp(Math.abs(u),.42,.87)*(1-ramp((y-cy)/ry,.37,.97))*ramp(v,-.98,-.40)
        const rear=-.29*Math.exp(-.36*u2-.47*v2)
        const weight=cfg.back*(1-ramp((y-cy)/ry,.02,1.04))
        z=rear+(z-rear)*seam
        follow=weight+(follow-weight)*seam
      }
    }else{
      z=cheek
      follow=1-.88*anchor*ramp(v,.20,1.05)
    }
    // Weak perspective. A small pitch/yaw cross term tilts the far eye.
    const dx=rx*((cyaw-1)*u*.72+sy*z)*follow
    const dy=ry*((cp-1)*v*.65+sp*(.84*cyaw*z-.25*sy*u))*follow
    return [c*dx-s*dy,s*dx+c*dy]
  }
}

/** Rigid jewellery tracks its attachment, including at nonzero FK and pitch. */
export function layerOffset(project:Projection,layer:Layer,part:RigPart){
  if(layer==="ear" || layer==="pin" || layer==="mount"){
    const delta=project(layer,...part.pivot)
    return ()=>delta
  }
  return (x:number,y:number)=>project(layer,x,y)
}
