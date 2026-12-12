// Both buffers are WebGL RGBA readbacks (origin at bottom left).
export interface Gap { x:number; y:number; w:number; h:number }

/** Candidate openings only. Eyelets, separated fingers and moving hair can be intentional. */
export function enclosedGaps(rest: Uint8Array, posed: Uint8Array, width:number, height:number, minPixels:number): Gap[] {
  const n = width * height;
  const visited = new Uint8Array(n), stack = new Uint32Array(n);
  const regions: Gap[] = [];
  let top = 0;
  function visit(i:number) {
    if (!visited[i] && posed[4*i+3] < 64) {
      stack[top++] = i;
      visited[i] = 1;
    }
  }
  for (let i=0; i<n; ++i) {
    visit(i);
    if (!top) continue;
    let left=width, bottom=height, right=0, upper=0, count=0, opaque=0;
    while (top) {
      const v = stack[--top], x=v%width, y=Math.floor(v/width);
      count++;
      if (rest[4*v+3] >= 192) opaque++;
      left=Math.min(left,x); right=Math.max(right,x);
      bottom=Math.min(bottom,y); upper=Math.max(upper,y);
      if (x>0) visit(v-1);
      if (x+1<width) visit(v+1);
      if (y>0) visit(v-width);
      if (y+1<height) visit(v+width);
    }
    if (left && bottom && right<width-1 && upper<height-1 && count>=minPixels && opaque/count>=.7)
      regions.push({x:left,y:height-1-upper,w:right+1-left,h:upper+1-bottom});
  }
  return regions;
}
