import type { Mesh } from "./types";
import type { Affine, RigPart } from "./rigTypes";

export function makeRigMesh(part: RigPart): Mesh {
  const [x,y,w,h]=part.bounds_canvas;
  const nx=Math.min(48,Math.max(2,Math.ceil(w/18))), ny=Math.min(48,Math.max(2,Math.ceil(h/18)));
  const mesh:Mesh={vertices:[],uvs:[],triangles:[],bone_ids:[part.bone_id],skin_indices:[],skin_weights:[],deform_mode:"lbs"};
  for(let j=0;j<=ny;j++) for(let i=0;i<=nx;i++) {
    mesh.vertices.push(x+w*i/nx,y+h*j/ny); mesh.uvs.push(i/nx,j/ny);
    mesh.skin_indices.push(0,0,0,0); mesh.skin_weights.push(1,0,0,0);
    if(i<nx && j<ny) {
      const a=j*(nx+1)+i,b=a+1,c=b+nx+1,d=c-1;
      mesh.triangles.push(a,b,c,a,c,d);
    }
  }
  return mesh;
}

// Rasterize shared triangle edges once on the GPU to avoid translucent seams.
export class RigMeshSurface {
  private surface=document.createElement("canvas");
  private gl=this.surface.getContext("webgl2",{alpha:true,premultipliedAlpha:true})!;
  private program:WebGLProgram;
  private positions:WebGLBuffer;
  private uvs:WebGLBuffer;
  private indices:WebGLBuffer;
  private textures=new WeakMap<HTMLImageElement,WebGLTexture>();
  constructor() {
    const gl=this.gl;
    if(!gl) throw Error("权重网格预览需要 WebGL 2");
    const program=gl.createProgram()!;
    const shader=(type:number,source:string)=>{
      const s=gl.createShader(type)!;gl.shaderSource(s,source);gl.compileShader(s);
      if(!gl.getShaderParameter(s,gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(s) || "shader error");
      gl.attachShader(program,s);gl.deleteShader(s);
    };
    shader(gl.VERTEX_SHADER,`#version 300 es
    layout(location=0) in vec2 point;layout(location=1) in vec2 uv;out vec2 coord;
    void main(){gl_Position=vec4(point,0.,1.);coord=uv;}`);
    shader(gl.FRAGMENT_SHADER,`#version 300 es
    precision mediump float;in vec2 coord;uniform sampler2D tex;out vec4 color;
    void main(){color=texture(tex,coord);}`);
    gl.linkProgram(program);
    if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error("网格着色器链接失败");
    this.program=program;this.positions=gl.createBuffer()!;this.uvs=gl.createBuffer()!;this.indices=gl.createBuffer()!;
  }
  draw(ctx:CanvasRenderingContext2D,image:HTMLImageElement,mesh:Mesh,deltas:Record<string,Affine>,zx:number,zy:number,ox:number,oy:number){
    const gl=this.gl,w=ctx.canvas.width,h=ctx.canvas.height;
    if(this.surface.width!==w)this.surface.width=w;if(this.surface.height!==h)this.surface.height=h;
    const points=new Float32Array(mesh.vertices.length);
    for(let v=0;v<points.length/2;v++){
      const x=mesh.vertices[2*v],y=mesh.vertices[2*v+1];let px=0,py=0;
      for(let k=4*v;k<4*v+4;k++){
        const weight=mesh.skin_weights[k];if(!weight)continue;
        const m=deltas[mesh.bone_ids[mesh.skin_indices[k]]];
        px+=weight*(m.a*x+m.c*y+m.tx);py+=weight*(m.b*x+m.d*y+m.ty);
      }
      points[v*2]=2*(zx*px+ox)/w-1;points[v*2+1]=1-2*(zy*py+oy)/h;
    }
    gl.viewport(0,0,w,h);gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT);gl.useProgram(this.program);
    let texture=this.textures.get(image);
    if(!texture){
      texture=gl.createTexture()!;this.textures.set(image,texture);gl.bindTexture(gl.TEXTURE_2D,texture);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,true);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,image);
      for(const param of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T])gl.texParameteri(gl.TEXTURE_2D,param,gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
    }else gl.bindTexture(gl.TEXTURE_2D,texture);
    const attribute=(loc:number,buf:WebGLBuffer,data:Float32Array)=>{
      gl.bindBuffer(gl.ARRAY_BUFFER,buf);gl.bufferData(gl.ARRAY_BUFFER,data,gl.STREAM_DRAW);
      gl.enableVertexAttribArray(loc);gl.vertexAttribPointer(loc,2,gl.FLOAT,false,0,0);
    };
    attribute(0,this.positions,points);attribute(1,this.uvs,new Float32Array(mesh.uvs));
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,this.indices);gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,new Uint32Array(mesh.triangles),gl.STREAM_DRAW);
    gl.drawElements(gl.TRIANGLES,mesh.triangles.length,gl.UNSIGNED_INT,0);
    ctx.resetTransform();ctx.drawImage(this.surface,0,0);
  }
}
