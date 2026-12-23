import {useEffect,useLayoutEffect,useMemo,useRef,useState} from "react";
import {poseMesh,RigMeshSurface} from "../engine/rigMesh";
import type {BoneGuide} from "../engine/autoBinding";
import type {Mesh} from "../engine/types";
import {inspectMesh} from "../engine/meshConstraints";
import {partWeights,triangleHeat} from "../engine/webglRenderer";
import {useI18n} from "../i18n";

type Props = {sample?:Float32Array;mesh:Mesh; image:HTMLImageElement; guides:BoneGuide[]; selected:string;
  angle:number; wire:boolean; heat:boolean; bones:boolean; zoom:number};

function testPose(guides:BoneGuide[],selected:string,degrees:number) {
  const r=degrees*Math.PI/180, c=Math.cos(r),s=Math.sin(r);
  const [x,y]=guides.find(b=>b.id===selected)?.head ?? [0,0];
  const rotate={a:c,b:s,c:-s,d:c,tx:x*(1-c)+y*s,ty:y*(1-c)-x*s};
  const rest={a:1,b:0,c:0,d:1,tx:0,ty:0};
  const affected=new Set([selected]);
  for(const guide of guides) if(guide.parent && affected.has(guide.parent)) affected.add(guide.id);
  return Object.fromEntries(guides.map(b=>[b.id,affected.has(b.id)?rotate:rest]));
}

export function MeshPreview({sample,mesh,image,guides,selected,angle,wire,heat,bones,zoom}:Props) {
  const { t, engineText } = useI18n();
  const canvas=useRef<HTMLCanvasElement>(null);
  const gpu=useRef<RigMeshSurface|null>(null);
  const [error,setError]=useState("");
  const [size,resize]=useState([1,1]);
  const [pan,move]=useState([0,0]);
  const drag=useRef<number[] | null>(null);
  const deltas=useMemo(()=>testPose(guides,selected,angle),[guides,selected,angle]);
  const points=useMemo(()=>sample??poseMesh(mesh,deltas),[sample,mesh,deltas]);
  const {flipped,compressed,risks}=useMemo(()=>{
    const risks:{index:number; flipped:boolean}[]=[];
    const stats=inspectMesh(mesh,points,(i,r)=>risks.push({index:3*i,flipped:r<=0}));
    return {...stats,risks};
  },[mesh,points]);
  useLayoutEffect(()=>{
    const target=canvas.current!;
    const observer=new ResizeObserver(()=>resize([target.clientWidth,target.clientHeight]));
    observer.observe(target);
    try {gpu.current=new RigMeshSurface();} catch(e){setError(String(e));}
    return ()=>{observer.disconnect();gpu.current?.dispose();gpu.current=null;};
  },[]);
  useEffect(()=>{
    if(!gpu.current || !canvas.current) return;
    const el=canvas.current,ctx=el.getContext("2d")!;
    const ratio=window.devicePixelRatio || 1;
    const w=el.width=Math.max(1,Math.round(size[0]*ratio));
    const h=el.height=Math.max(1,Math.round(size[1]*ratio));
    let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;
    for(let i=0;i<points.length;i+=2){
      x0=Math.min(x0,points[i]); x1=Math.max(x1,points[i]);
      y0=Math.min(y0,points[i+1]); y1=Math.max(y1,points[i+1]);
    }
    const z=.88*zoom*Math.min(w/Math.max(x1-x0,1),h/Math.max(y1-y0,1));
    const ox=(w-z*(x0+x1))/2+pan[0]*ratio,oy=(h-z*(y0+y1))/2+pan[1]*ratio;
    gpu.current.drawPosed(ctx,image,mesh,points,z,z,ox,oy);
    ctx.setTransform(z,0,0,z,ox,oy);
    const px=ratio/z, weights=heat?partWeights({mesh},selected):null;
    const edges=new Path2D(),t=mesh.triangles;
    for(let i=0;i<t.length && (heat||wire);i+=3) {
      const a=t[i],b=t[i+1],c=t[i+2];
      const ax=points[a*2], ay=points[a*2+1], bx=points[b*2], by=points[b*2+1], cx=points[c*2], cy=points[c*2+1];
      const path=weights?new Path2D():edges;
      path.moveTo(ax,ay); path.lineTo(bx,by); path.lineTo(cx,cy); path.closePath();
      if(weights){
        ctx.globalAlpha=.57;
        ctx.fillStyle=triangleHeat(ctx,ax,ay,bx,by,cx,cy,weights[a],weights[b],weights[c]);
        ctx.fill(path);
        if(wire)edges.addPath(path);
      }
    }
    if(wire){
      ctx.globalAlpha=.62;
      ctx.lineWidth=.7*px; ctx.strokeStyle=heat?"#e6fbff":"#68f3ff"; ctx.stroke(edges);
    }
    ctx.globalAlpha=1;
    // Show the failing faces even if the user has hidden the wire overlay.
    for(const {index,flipped} of risks) {
      ctx.strokeStyle=flipped?"#ff4562":"#ffc635";
      ctx.lineWidth=2.5*px; ctx.lineJoin="round";
      ctx.beginPath();
      for(let j=0;j<3;j++) {
        const k=2*t[index+j];
        if(!j) ctx.moveTo(points[k],points[k+1]);
        else ctx.lineTo(points[k],points[k+1]);
      }
      ctx.closePath(); ctx.stroke();
    }
    if(bones) for(const b of guides) {
      if(!mesh.bone_ids.includes(b.id) && b.id!==selected) continue;
      const m=deltas[b.id], [x,y]=b.head,[u,v]=b.tail;
      ctx.save();ctx.transform(m.a,m.b,m.c,m.d,m.tx,m.ty);
      ctx.strokeStyle="#0b1320";ctx.lineCap="round";ctx.lineWidth=5*px;
      ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(u,v);ctx.stroke();
      ctx.lineWidth=2.5*px;ctx.strokeStyle=b.id===selected?"#ffb11a":"#d4e2e9";ctx.stroke();
      ctx.fillStyle=ctx.strokeStyle;ctx.strokeStyle="#0b1320";ctx.lineWidth=1.5*px;
      ctx.beginPath();ctx.arc(x,y,4*px,0,Math.PI*2);ctx.fill();ctx.stroke();ctx.restore();
    }
  },[image,mesh,selected,wire,heat,bones,size,guides,points,deltas,pan,zoom,risks]);
  return <div className="mw-picture">
    <canvas ref={canvas} aria-label={t("Mesh preview", "网格预览")} onPointerDown={e=>{
      drag.current=[e.clientX-pan[0],e.clientY-pan[1]];e.currentTarget.setPointerCapture(e.pointerId);
    }} onLostPointerCapture={()=>drag.current=null}
      onPointerMove={e=>{if(drag.current)move([e.clientX-drag.current[0],e.clientY-drag.current[1]]);}}
      onDoubleClick={()=>move([0,0])}/>
    {error && <output role="alert">{engineText(error)}</output>}
    <small>{mesh.vertices.length/2} {t("verts", "顶点")}  {mesh.triangles.length/3} {t("tris", "三角形")}  <span data-risk={!!flipped}>{t("Flips", "翻面")} {flipped}</span>  <span data-compressed={!!compressed}>{t("Squashed", "挤压")} {compressed}</span></small>
  </div>;
}
