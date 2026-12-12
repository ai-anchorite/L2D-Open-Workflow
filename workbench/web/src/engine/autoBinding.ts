import type { Mesh, Vec2 } from "./types";
import type { RigProject } from "./rigTypes";

export type Geometry = Pick<Mesh,"vertices"|"uvs"|"triangles">;
export type BoneGuide = { id:string; parent:string|null; head:Vec2; tail:Vec2 };
export type MeshTarget = {
  id:string; file:string; bounds:[number,number,number,number];
  mesh?:Mesh; primary:string; suggested:string[];
};

export function rigTargets(project:RigProject):MeshTarget[] {
  return project.parts.filter(p=>p.visible && !p.locked).map(p=>{
    const owner=project.bones.find(b=>b.id===p.bone_id)!;
    // Include connected joints only. Siblings that happen to overlap the part
    // in the source pose should not acquire weight by proximity.
    const suggested=[p.bone_id];
    for(const b of project.bones) {
      if (b.helper || b.id===owner.id) continue;
      const near=(a:Vec2,c:Vec2)=>Math.hypot(a[0]-c[0],a[1]-c[1]) <= Math.max(2,owner.length*.28);
      if ((b.id===owner.parent && near(b.tip_canvas,owner.pivot_canvas)) ||
          (b.parent===owner.id && near(b.pivot_canvas,owner.tip_canvas))) suggested.push(b.id);
    }
    return {id:p.id,file:p.file,bounds:p.bounds_canvas,mesh:p.mesh,primary:p.bone_id,
      suggested:p.mesh?.bone_ids.length ? p.mesh.bone_ids : suggested};
  });
}

function topology({vertices:v,triangles:t}:Geometry) {
  const edges = Array.from({length:v.length/2},()=>new Map<number,number>());
  let total=0, count=0;
  for(let i=0; i<t.length; i+=3) for(let k=0; k<3; k++) {
    const a=t[i+k], b=t[i+(k+1)%3];
    if(a===b || edges[a].has(b)) continue;
    const d=Math.hypot(v[2*a]-v[2*b], v[2*a+1]-v[2*b+1]);
    if(d===0) continue;
    total+=d; count++;
    edges[a].set(b,d); edges[b].set(a,d);
  }
  if(!count) throw Error("网格中没有有效的三角边");
  return {edges,triangles:t,spacing:total/count};
}

// A bone sample may lie on a long triangle whose corners are farther away than
// a neighbouring island. Measure to the surface first, not its closest vertex.
function seedFace(v:number[],triangles:number[],x:number,y:number) {
  let best=Infinity, face=0;
  for(let i=0;i<triangles.length;i+=3) {
    let positive=false, negative=false, d=Infinity;
    for(let j=0;j<3;j++) {
      const a=2*triangles[i+j],b=2*triangles[i+(j+1)%3];
      const dx=v[b]-v[a],dy=v[b+1]-v[a+1],u=x-v[a],w=y-v[a+1];
      const side=dx*w-dy*u;
      positive ||= side>0; negative ||= side<0;
      const t=Math.min(1,Math.max(0,(u*dx+w*dy)/(dx*dx+dy*dy || 1)));
      d=Math.min(d,(u-t*dx)**2+(w-t*dy)**2);
    }
    if(!positive || !negative) return i;
    if(d<best){best=d;face=i;}
  }
  return face;
}

// Seed along the bone, then relax distances along actual triangle edges. Unlike
// direct distances this cannot shortcut across a cutout or to a detached island.
function surfaceDistance(v:number[], graph:ReturnType<typeof topology>, bone:BoneGuide) {
  const {edges,spacing}=graph, n=edges.length;
  const [x,y]=bone.head, dx=bone.tail[0]-x, dy=bone.tail[1]-y;
  const dist=new Float64Array(n).fill(Infinity);
  const queued=new Uint8Array(n), queue:number[]=[];
  function offer(i:number,d:number) {
    if (d>=dist[i]) return;
    dist[i]=d;
    if(!queued[i]) {queue.push(i);queued[i]=1;}
  }
  const steps=Math.min(96,Math.max(1,Math.ceil(2*Math.hypot(dx,dy)/spacing)));
  for(let k=0;k<=steps;k++){
    const px=x+dx*k/steps, py=y+dy*k/steps;
    const face=seedFace(v,graph.triangles,px,py);
    for(let j=0;j<3;j++) {
      const i=graph.triangles[face+j];
      offer(i,Math.hypot(v[i*2]-px,v[i*2+1]-py));
    }
  }
  for(let head=0;head<queue.length;head++) {
    const i=queue[head]; queued[i]=0;
    for(const [j,length] of edges[i]) offer(j,dist[i]+length);
  }
  return dist;
}

function segmentDistance(x:number,y:number,b:BoneGuide) {
  const dx=b.tail[0]-b.head[0],dy=b.tail[1]-b.head[1];
  const u=x-b.head[0],v=y-b.head[1];
  const t=Math.min(1,Math.max(0,(dx*u+dy*v)/(dx*dx+dy*dy || 1)));
  return Math.hypot(u-t*dx,v-t*dy);
}

/** Same canvas-space geometry and four-channel packing for both workbenches. */
export function autoBind(geometry:Geometry, bones:readonly BoneGuide[], softness=1):Mesh {
  if (!bones.length || new Set(bones.map(b=>b.id)).size!==bones.length) throw Error("请选择参与绑定的骨骼，每根骨骼只选一次");
  const graph=topology(geometry), v=geometry.vertices;
  const distances=bones.map(b=>surfaceDistance(v,graph,b));
  let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;
  for(let i=0;i<v.length;i+=2){
    x0=Math.min(x0,v[i]); y0=Math.min(y0,v[i+1]); x1=Math.max(x1,v[i]); y1=Math.max(y1,v[i+1]);
  }
  const span=Math.max(x1-x0,y1-y0);
  const sigma=Math.max(span*.06,Math.min(span*.10,graph.spacing*1.4))*softness;
  if (!Number.isFinite(sigma) || sigma<=0) throw Error("请检查网格尺寸与过渡宽度");
  const mesh:Mesh={...geometry,bone_ids:bones.map(b=>b.id),deform_mode:"lbs",skin_indices:[],skin_weights:[]};
  // Islands untouched by every guide (e.g. a detached glint) follow one bone as
  // a rigid unit. Nearest-per-vertex would stretch them between unrelated bones.
  const fallback=new Int32Array(v.length/2).fill(-1);
  function bindIsland(first:number) {
    let nearest=Infinity, owner=0;
    const island=[first]; fallback[first]=0;
    for(let k=0;k<island.length;k++){
      const i=island[k];
      for(const [j,b] of bones.entries()){
        const d=segmentDistance(v[2*i],v[2*i+1],b);
        if(d<nearest){nearest=d;owner=j;}
      }
      for(const j of graph.edges[i].keys()) if(fallback[j]<0){fallback[j]=0;island.push(j);}
    }
    for(const i of island) fallback[i]=owner;
  }
  for(let i=0;i<v.length/2;i++){
    const best=distances.map((row,j)=>({j,d:row[i]})).filter(e=>Number.isFinite(e.d))
      .sort((a,b)=>a.d-b.d).slice(0,4);
    if(!best.length){
      if(fallback[i]<0) bindIsland(i);
      best.push({j:fallback[i],d:0});
    }
    const weights=best.map(({d})=>Math.exp(-.5*((d-best[0].d)/sigma)**2));
    const total=weights.reduce((s,w)=>s+w,0);
    let left=1;
    for(let k=0;k<4;k++){
      const w=k>=weights.length ? 0 : k===weights.length-1 ? left : Math.min(left,weights[k]/total);
      mesh.skin_indices.push(best[k]?.j ?? 0);
      mesh.skin_weights.push(w);
      left-=w;
    }
  }
  return mesh;
}
