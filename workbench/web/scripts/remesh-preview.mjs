import {execFileSync} from "node:child_process";
import {resolve,relative,isAbsolute,sep} from "node:path";
import assert from "node:assert/strict";

// Decode alpha with the same Pillow installation as the project builders.
// Restrict part inputs to the selected export directory and never write images.
function readLayer(directory, file) {
  const path=resolve(directory,file);
  const name=relative(directory,path);
  if(name===".." || name.startsWith(".."+sep) || isAbsolute(name)) throw Error("Texture outside export directory");
  const bytes=execFileSync("python",["-B","-c",`
from PIL import Image
import struct,sys
with Image.open(sys.argv[1]) as im:
    sys.stdout.buffer.write(struct.pack("<II", im.width, im.height))
    sys.stdout.buffer.write(im.convert("RGBA").getchannel("A").tobytes())
`,path],{maxBuffer:128*1024*1024});
  const width=bytes.readUInt32LE(0),height=bytes.readUInt32LE(4);
  const alpha=bytes.subarray(8);
  assert.equal(alpha.length,width*height);
  return {width,height,alpha};
}

// Count each texel center once regardless of triangle winding and shared edges.
function coverage(mesh,{width,height,alpha}) {
  const {uvs,vertices,triangles,skin_weights,skin_indices,bone_ids}=mesh;
  const count=vertices.length/2;
  assert(count>=3 && uvs.length===vertices.length && uvs.every(x=>x>=0 && x<=1));
  assert(triangles.length>0 && triangles.length%3===0 && triangles.every(i=>Number.isInteger(i) && i>=0 && i<count));
  assert(skin_indices.length===4*count && skin_indices.every(i=>Number.isInteger(i) && i>=0 && i<bone_ids.length));
  assert(skin_weights.length===4*count && skin_weights.every(w=>w>=0 && w<=1));
  for(let i=0;i<skin_weights.length;i+=4) {
    const sum=skin_weights[i]+skin_weights[i+1]+skin_weights[i+2]+skin_weights[i+3];
    assert(Math.abs(sum-1)<=1e-4,"Unnormalized vertex weights");
  }
  const seen=new Uint8Array(width*height);
  for(let i=0;i<triangles.length;i+=3) {
    const a=triangles[i]*2,b=triangles[i+1]*2,c=triangles[i+2]*2;
    const ax=uvs[a]*width,ay=uvs[a+1]*height,bx=uvs[b]*width,by=uvs[b+1]*height;
    const cx=uvs[c]*width,cy=uvs[c+1]*height;
    const left=Math.floor(Math.min(ax,bx,cx)),right=Math.ceil(Math.max(ax,bx,cx));
    const top=Math.floor(Math.min(ay,by,cy)),bottom=Math.ceil(Math.max(ay,by,cy));
    const sign=Math.sign((bx-ax)*(cy-ay)-(cx-ax)*(by-ay));
    assert(sign,"Degenerate triangle UV");
    for(let y=top;y<bottom;y++) for(let x=left;x<right;x++) {
      const px=x+.5,py=y+.5;
      if(sign*((bx-ax)*(py-ay)-(by-ay)*(px-ax))>=-1e-8 &&
         sign*((cx-bx)*(py-by)-(cy-by)*(px-bx))>=-1e-8 &&
         sign*((ax-cx)*(py-cy)-(ay-cy)*(px-cx))>=-1e-8) seen[y*width+x]=1;
    }
  }
  let opaque=0,missed=0,transparent=0;
  for(let i=0;i<alpha.length;i++) {
    if(alpha[i]) {opaque++; if(!seen[i])missed++;}
    else if(seen[i])transparent++;
  }
  return {vertices:count,triangles:triangles.length/3,opaque,missed,transparent};
}

export async function remeshPreview(server,task,rig,parts,density) {
  if(!Number.isFinite(density) || density<.6 || density>2) throw Error("Density must be between 0.6 and 2");
  const {adaptiveGeometry}=await server.ssrLoadModule("/src/engine/adaptiveGeometry.ts");
  const {transferWeights}=await server.ssrLoadModule("/src/engine/weightTransfer.ts");
  const bones=new Map(rig.bones.map(b=>[b.id,b]));
  const eligible=parts.filter(p=>!p.locked);
  assert(eligible.length,"No editable LBS meshes");
  return eligible.map(p=>{
    try {
      const img=readLayer(resolve(task,"export"),p.file);
      const original=coverage(p.mesh,img);
      const joints=p.mesh.bone_ids.flatMap(id=>[bones.get(id).head,bones.get(id).tail]);
      const geometry=adaptiveGeometry(img.alpha,img.width,img.height,p.bounds,joints,density);
      const next=transferWeights(p.mesh,geometry);
      const candidate=coverage(next,img);
      // resolveActiveParts can return a shallow slot overlay. Update the mesh
      // itself so the subsequent scan reads the correct in-memory variant.
      Object.assign(p.mesh,next);
      return {part:p.id,original,candidate};
    } catch(error) {throw Error(p.id+" — "+error.message,{cause:error});}
  });
}
