import {describe, expect, it} from "vitest";
import {enclosedGaps} from "./alphaGaps";

describe("screen-space gap candidates",()=>{
  it("ignores silhouette, small holes and existing openings, and inverts the WebGL y axis",()=>{
    const rest=new Uint8Array(12*12*4).fill(255);
    rest[4*(3*12+3)+3]=rest[4*(3*12+4)+3]=0;
    const pose=rest.slice();
    for(const i of [0,1,2,3,5*12+3,9*12+4,9*12+5,9*12+6]) pose[4*i+3]=0;
    expect(enclosedGaps(rest,pose,12,12,2)).toEqual([{x:4,y:2,w:3,h:1}]);
    expect(enclosedGaps(rest,rest,12,12,1)).toEqual([]);
  });
  it("rejects background even when it touches only the bottom or right border",()=>{
    const rest=new Uint8Array(16*4).fill(255), pose=rest.slice();
    for(const i of [1,5,10,11]) pose[4*i+3]=0;
    expect(enclosedGaps(rest,pose,4,4,1)).toEqual([]);
  });
});
