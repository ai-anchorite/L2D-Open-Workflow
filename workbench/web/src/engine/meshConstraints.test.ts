import {describe,it,expect} from "vitest";
import {inspectMesh, protectMesh} from "./meshConstraints";
import type {Mesh} from "./types";

function square(): Mesh {
  return {vertices:[0,0,10,0,10,10,0,10], triangles:[0,1,2,0,2,3], deform_mode:"lbs",
    uvs:[0,0,1,0,1,1,0,1], bone_ids:["pin"], skin_indices:[], skin_weights:[]};
}

describe("signed area projection",()=>{
  it("fixes a flipped triangle sharing an edge without mutating rest geometry",()=>{
    for(const reverse of [true,false]) {
      const mesh=square();
      if(reverse) mesh.triangles.reverse();
      const orig=structuredClone(mesh);
      const p=new Float32Array([0,0,10,0,8,-2,0,10]);
      expect(inspectMesh(mesh,p).flipped).toBe(1);
      protectMesh(mesh,p);
      expect(inspectMesh(mesh,p).minimum).toBeGreaterThan(.17);
      expect(mesh).toEqual(orig);
      expect(p[0]+p[2]+p[4]+p[6]).toBeCloseTo(18);
      expect(p[1]+p[3]+p[5]+p[7]).toBeCloseTo(8);
    }
  });
  it("leaves rotated and translated healthy geometry and intentional eye closure alone",()=>{
    const mesh=square();
    for(const points of [mesh.vertices,[30,20,30,30,20,30,20,20]]) {
      const p=new Float64Array(points);
      protectMesh(mesh,p);
      expect([...p]).toEqual(points);
    }
    mesh.deform_mode="face_cage";
    const closed=[0,0,10,0,10,.1,0,.1], p=new Float64Array(closed);
    protectMesh(mesh,p);
    expect([...p]).toEqual(closed);
  });
  it("flags a degenerate reference and reports a fully collapsed mesh without NaNs",()=>{
    const mesh=square();
    mesh.triangles.push(0,1,0);
    const p=new Float64Array(8);
    protectMesh(mesh,p);
    expect(inspectMesh(mesh,p)).toMatchObject({invalid:1,flipped:2});
    expect(p.every(Number.isFinite)).toBe(true);
  });
});
