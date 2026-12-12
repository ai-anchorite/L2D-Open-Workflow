import { describe, it, expect } from "vitest";
import { autoBind, type BoneGuide } from "./autoBinding";
const segments:BoneGuide[]=[
  {id:"A",parent:null,head:[0,5],tail:[50,5]},
  {id:"B",parent:"A",head:[50,5],tail:[100,5]},
];
const strip={vertices:[0,0,0,10, 25,0,25,10, 50,0,50,10, 75,0,75,10, 100,0,100,10],
  uvs:[],triangles:Array.from({length:4},(_,i)=>2*i).flatMap(i=>[i,i+2,i+1,i+1,i+2,i+3])};
describe("surface weights",()=>{
  it("blends a connected joint, preserves normalization and orders no more than four influences",()=>{
    const mesh=autoBind(strip,segments);
    expect(mesh.skin_weights[0]).toBeGreaterThan(.99);
    expect(mesh.skin_weights[16]).toBeCloseTo(.5);
    expect(mesh.skin_indices[32]).toBe(1);
    const many=autoBind(strip,Array.from({length:7},(_,i)=>({...segments[i%2],id:String(i)})));
    expect(many.skin_indices.length).toBe(strip.vertices.length*2);
    for(let i=0;i<many.skin_weights.length;i+=4){
      expect(many.skin_weights.slice(i,i+4).reduce((a,b)=>a+b,0)).toBeCloseTo(1,12);
    }
    expect(autoBind(strip,segments,1.8).skin_weights[9]).toBeGreaterThan(mesh.skin_weights[9]);
  });
  it("keeps disconnected, nearly touching strips independent and loose islands rigid",()=>{
    const g={vertices:[0,0,20,0,20,1,0,1, 0,1.1,20,1.1,20,2,0,2, 0,4,2,4,1,5],
      triangles:[0,1,2,0,2,3,4,5,6,4,6,7,8,9,10],uvs:[]};
    const m=autoBind(g,[{id:"top",parent:null,head:[0,0],tail:[20,0]},
      {id:"bottom",parent:null,head:[0,2],tail:[20,2]}]);
    for(let i=0;i<11;i++){
      expect(m.skin_indices[i*4]).toBe(i<4?0:1);
      expect(m.skin_weights[i*4]).toBe(1);
    }
  });
  it("rejects empty and duplicate bone lists",()=>{
    expect(()=>autoBind(strip,[])).toThrow();
    expect(()=>autoBind(strip,[segments[0],segments[0]])).toThrow();
  });
});
