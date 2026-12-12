import type { Mesh, MeshRig, Pose, RigPart, Vec2 } from './types'
import {faceEnabled,faceVariantMix} from "./faceDeformers"
import {analyzeFaceTexture,type FaceProfile} from "./faceProfiles"
import {detailSources,resolveDetails,detailProfiles} from "./textureDetail"
import {headLayer} from "./headTurn"
import {refineFacePart} from "./faceGeometry"
import type { Inspection } from './deformationAudit'
import { inspectMesh, protectMesh } from './meshConstraints'
import { enclosedGaps } from './alphaGaps'
import { findArmJoints, jointPosition, type ArmJoints } from './armJoints'
import { closedLashMix, deformPart, eyeOpenness, resolveActiveParts, getActivePartMesh, solveFK, transformPoint, pickGrabBone } from './skinning'

/** Zoom is CSS pixels per rig pixel. Pan locates the rig origin in viewport CSS pixels. */
export interface Camera {
  zoom: number
  panX: number
  panY: number
}

export function computeFramingCamera(rig: MeshRig, presetName: keyof MeshRig['framing'],
  viewportW: number, viewportH: number): Camera {
  const preset = rig.framing[presetName]
  const [w, h] = rig.canvas
  const zoom = Math.min(viewportW / w, viewportH / h) * preset.zoom
  return { zoom, panX: viewportW / 2 - zoom * preset.focus[0] * w,
    panY: viewportH / 2 - zoom * preset.focus[1] * h }
}

export interface OverlayOptions {
  inspection?: Inspection
  autoFrame?: boolean
  faceWire?: boolean
  headWire?: boolean
  wireframe?: boolean
  heatmap?: boolean
  bones?: boolean
  centerGuide?: boolean
  selectedPartId?: string
  selectedBoneId?: string
  hoveredBoneId?: string
  /** Center and radius in rig canvas pixels, including during posed editing. */
  grabGuide?: { from: Vec2; to: Vec2; label?: string }
  brush?: { x: number; y: number; radius: number }
}

const meshVertex = `#version 300 es
layout(location=0) in vec2 position;
layout(location=1) in vec2 uv;
uniform vec2 viewport;
uniform vec3 camera;
uniform vec3 lipAxis;
uniform vec4 elbowTurn;
uniform vec4 wristTurn;
uniform vec3 sleeve;
out vec2 elbowOffset;
out vec2 texCoord;
out vec2 lipMoments;
vec2 turn(vec2 p, vec4 joint) {
  vec2 d = p - joint.xy;
  return joint.xy + mat2(joint.z, joint.w, -joint.w, joint.z) * d;
}
void main() {
  vec2 pos = position;
  elbowOffset = position - elbowTurn.xy;
  if (sleeve.z > 0.) {
    float wrist = smoothstep(sleeve.y - .06, sleeve.y + .06, uv.y);
    pos = turn(mix(position, turn(position, wristTurn), wrist), elbowTurn);
  }
  vec2 screen = (pos * camera.x + camera.yz) / viewport;
  gl_Position = vec4(screen * vec2(2., -2.) + vec2(-1., 1.), 0., 1.);
  texCoord = uv;
  float u = dot(lipAxis.xy, uv) + lipAxis.z;
  lipMoments = vec2(u, u*u);
}`

const meshFragment = `#version 300 es
precision highp float;
in vec2 texCoord;
in vec2 lipMoments;
in vec2 elbowOffset;
uniform vec3 sleeve;
uniform vec2 smileUV;
uniform sampler2D baseTexture;
uniform sampler2D variantTexture;
uniform float variantMix;
uniform float alphaMul;
uniform float alphaCutoff;
out vec4 color;
void main() {
  // The rig exporter stores the mouth as two triangles. Restore the interior curvature lost
  // when the corner displacements were interpolated across each triangle.
  vec2 uv = texCoord + smileUV * (lipMoments.x * lipMoments.x - lipMoments.y);
  if (any(lessThan(uv, vec2(0.))) || any(greaterThan(uv, vec2(1.)))) discard;
  vec4 base = texture(baseTexture, uv);
  vec4 variant = texture(variantTexture, uv);
  color = mix(base, variant, variantMix) * alphaMul;
  // Both segments share a rounded cap at the elbow. The forearm draws on top.
  if (sleeve.z != 0. && (uv.y - sleeve.x) * sleeve.z < 0.) {
    color *= 1. - smoothstep(abs(sleeve.z) - 1., abs(sleeve.z) + 1., length(elbowOffset));
  }
  if (color.a < alphaCutoff) discard;
}`

// Resolve premultiplied source-over into the straight-alpha canvas requested by the host.
const resolveVertex = `#version 300 es
void main() {
  vec2 pos = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(pos * 2. - 1., 0., 1.);
}`
const resolveFragment = `#version 300 es
precision highp float;
uniform sampler2D composite;
out vec4 color;
void main() {
  vec4 p = texelFetch(composite, ivec2(gl_FragCoord.xy), 0);
  color = vec4(p.a > 0. ? p.rgb / p.a : vec3(0.), p.a);
}`

function program(gl: WebGL2RenderingContext, vertex: string, fragment: string) {
  const handle = gl.createProgram()!
  const shaders: WebGLShader[] = []
  try {
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const shader = gl.createShader(type)!
      shaders.push(shader)
      gl.shaderSource(shader, source)
      gl.compileShader(shader)
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) || 'Shader compilation failed')
      gl.attachShader(handle, shader)
    }
    gl.linkProgram(handle)
    if (!gl.getProgramParameter(handle, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(handle) || 'Shader linking failed')
    return handle
  } catch (error) {
    gl.deleteProgram(handle)
    throw error
  } finally {
    for (const shader of shaders) gl.deleteShader(shader)
  }
}

interface Geometry {
  vao: WebGLVertexArrayObject
  position: WebGLBuffer
  uv: WebGLBuffer
  indices: WebGLBuffer
  vertices: Float32Array
}

function geometry(gl: WebGL2RenderingContext, mesh: Mesh): Geometry {
  const vao = gl.createVertexArray()!
  gl.bindVertexArray(vao)
  const vertices = new Float32Array(mesh.vertices)
  const position = gl.createBuffer()!
  gl.bindBuffer(gl.ARRAY_BUFFER, position)
  gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.DYNAMIC_DRAW)
  gl.enableVertexAttribArray(0)
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
  const uv = gl.createBuffer()!
  gl.bindBuffer(gl.ARRAY_BUFFER, uv)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(mesh.uvs), gl.STATIC_DRAW)
  gl.enableVertexAttribArray(1)
  gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, 0)
  const indices = gl.createBuffer()!
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices)
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(mesh.triangles), gl.STATIC_DRAW)
  gl.bindVertexArray(null)
  return { vao, position, uv, indices, vertices }
}

const heatStops = [
  [0, 30, 58, 138], [.35, 34, 211, 238], [.7, 250, 204, 21], [1, 239, 68, 68],
] as const

function heatColor(w: number) {
  const i = w < .35 ? 0 : w < .7 ? 1 : 2
  const lo = heatStops[i], hi = heatStops[i + 1]
  const t = Math.min(1, Math.max(0, (w - lo[0]) / (hi[0] - lo[0])))
  const channel = (k: 1 | 2 | 3) => Math.round(lo[k] + t * (hi[k] - lo[k]))
  return `rgb(${channel(1)},${channel(2)},${channel(3)})`
}

export function partWeights(part: Pick<RigPart,"mesh">, boneId: string) {
  const { bone_ids, skin_indices, skin_weights, vertices } = part.mesh
  const index = bone_ids.indexOf(boneId)
  const values = new Float32Array(vertices.length / 2)
  for (let i = 0; i < skin_indices.length; i++)
    if (skin_indices[i] === index) values[Math.floor(i / 4)] += skin_weights[i]
  return values
}

// A linear CanvasGradient along the gradient of the triangle's barycentric weight field.
export function triangleHeat(ctx: CanvasRenderingContext2D, ax: number, ay: number,
  bx: number, by: number, cx: number, cy: number, wa: number, wb: number, wc: number) {
  const det = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
  if (Math.abs(det) < 1e-8 || Math.max(wa, wb, wc) - Math.min(wa, wb, wc) < 1e-5) return heatColor(wa)
  const gx = ((wb - wa) * (cy - ay) - (wc - wa) * (by - ay)) / det
  const gy = ((bx - ax) * (wc - wa) - (cx - ax) * (wb - wa)) / det
  const norm = gx * gx + gy * gy
  const x = ax - wa * gx / norm, y = ay - wa * gy / norm
  const gradient = ctx.createLinearGradient(x, y, x + gx / norm, y + gy / norm)
  for (const [stop, r, g, b] of heatStops) gradient.addColorStop(stop, `rgb(${r},${g},${b})`)
  return gradient
}

export class PortraitRenderer {
  characterOffset: Vec2 = [0, 0]
  camera: Camera = { zoom: 1, panX: 0, panY: 0 }
  private readonly gl: WebGL2RenderingContext
  private readonly ctx: CanvasRenderingContext2D | null
  private readonly meshProgram: WebGLProgram
  private readonly resolveProgram: WebGLProgram
  private readonly composite: WebGLTexture
  private readonly uniforms: Record<'viewport'|'camera'|'alphaMul'|'variantMix'|'alphaCutoff'|'lipAxis'|'smileUV'|'elbowTurn'|'wristTurn'|'sleeve', WebGLUniformLocation | null>
  private readonly armJoints = new Map<string, ArmJoints>()
  private rig?: MeshRig
  private readonly meshes = new Map<string | Mesh, Geometry>()
  private readonly faceMeshes = new Map<Mesh, {base: Mesh; variant: Mesh}>()
  private readonly faceProfiles = new Map<string,FaceProfile>()
  private details=resolveDetails(new Map(),new Map())
  private hdProfiles = new Map<string,FaceProfile>()
  detailStats(){return this.details.stats}
  underlayStats(){
    const files=this.rig ? resolveActiveParts(this.rig).flatMap(p=>p.underlay_file?[p.underlay_file]:[]) : []
    return {loaded:files.filter(file=>this.textures.has(file)).length,total:files.length}
  }
  private texture(file:string) {
    const hd=this.rig?.character_overrides?.hd_textures!==false && this.details.files.get(file)
    return this.textures.get(hd || file)
  }
  private readonly faceOpacity = new Map<RigPart,number>()
  private readonly textures = new Map<string, WebGLTexture>()
  private world?: ReturnType<typeof solveFK>
  private lastPose?: Pose
  private lastOptions: OverlayOptions = {}
  private load?: AbortController
  private width = 1
  private height = 1
  private disposed = false

  constructor(private readonly canvas: HTMLCanvasElement, private readonly overlay?: HTMLCanvasElement,
    private readonly onTextureError?: (error: Error) => void) {
    const gl = canvas.getContext('webgl2', {
      alpha: true, antialias: true, stencil: true, premultipliedAlpha: false,
    })
    if (!gl || !gl.getContextAttributes()?.stencil) throw new Error('Portrait preview requires WebGL2 with a stencil buffer')
    this.gl = gl
    this.ctx = overlay?.getContext('2d') ?? null
    this.meshProgram = program(gl, meshVertex, meshFragment)
    this.resolveProgram = program(gl, resolveVertex, resolveFragment)
    const location = (name: string) => gl.getUniformLocation(this.meshProgram, name)
    this.uniforms = { viewport: location('viewport'), camera: location('camera'),
      elbowTurn: location('elbowTurn'), wristTurn: location('wristTurn'), sleeve: location('sleeve'),
      lipAxis: location('lipAxis'), smileUV: location('smileUV'),
      alphaMul: location('alphaMul'), variantMix: location('variantMix'), alphaCutoff: location('alphaCutoff') }
    gl.useProgram(this.meshProgram)
    gl.uniform1i(location('baseTexture'), 0)
    gl.uniform1i(location('variantTexture'), 1)
    this.composite = gl.createTexture()!
    this.resize(canvas.clientWidth || canvas.width, canvas.clientHeight || canvas.height)
  }

  /** Call on viewport/DPR changes. Both canvases occupy the same CSS box. */
  resize(width: number, height: number, dpr = window.devicePixelRatio || 1) {
    if (!(width > 0 && height > 0 && dpr > 0) || this.disposed) return
    this.width = width
    this.height = height
    const w = Math.max(1, Math.round(width * dpr)), h = Math.max(1, Math.round(height * dpr))
    for (const canvas of [this.canvas, this.overlay]) {
      if (!canvas) continue
      if (canvas.width !== w) canvas.width = w
      if (canvas.height !== h) canvas.height = h
      canvas.style.width = `${width}px`
      canvas.style.height = `${height}px`
    }
    const gl = this.gl
    gl.bindTexture(gl.TEXTURE_2D, this.composite)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.drawingBufferWidth, gl.drawingBufferHeight, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    if (this.rig) this.render(this.lastPose, this.lastOptions)
  }

  private effectiveCamera(): Camera {
    let { zoom, panX, panY } = this.camera
    const weight = this.lastOptions?.autoFrame && this.lastPose?.pullBack
    if (weight && this.rig) {
      const [w, h] = this.rig.canvas
      const wide = Math.min(this.width / (w * 1.35), this.height / (h * .625))
      if (wide < zoom) {
        zoom += (wide - zoom) * weight
        panX += (this.width / 2 - wide * w * .48 - panX) * weight
        panY += (this.height / 2 - wide * h * .28 - panY) * weight
      }
    }
    const [ox, oy] = this.characterOffset
    return { zoom, panX: panX + ox * zoom, panY: panY + oy * zoom }
  }

  pickGrabTarget(x: number, y: number) {
    return this.rig && this.world ? pickGrabBone(this.rig, this.world, ...this.screenToCanvas(x, y)) : null
  }

  canvasToScreen(x: number, y: number): Vec2 {
    const {zoom, panX, panY} = this.effectiveCamera()
    return [x * zoom + panX, y * zoom + panY]
  }
  screenToCanvas(x: number, y: number): Vec2 {
    const {zoom, panX, panY} = this.effectiveCamera()
    return [(x - panX) / zoom, (y - panY) / zoom]
  }

  /** Hit-test the last rendered pose. Prefer the selected bone at a shared joint. */
  pickBoneHandle(screenX: number, screenY: number, radiusCSS = 7, selectedBoneId?: string) {
    let hit: { boneId: string; handle: 'head' | 'tail' } | undefined
    let nearest = radiusCSS * radiusCSS
    if (!this.rig || !this.world) return hit
    for (const bone of this.rig.bones) {
      const delta = this.world.get(bone.id)
      if (!delta) continue
      for (const handle of ['head', 'tail'] as const) {
        const [x, y] = this.canvasToScreen(...transformPoint(delta, ...bone[handle]))
        const d = (x - screenX) ** 2 + (y - screenY) ** 2
        if (d < nearest || (d === nearest && (!hit || bone.id === selectedBoneId))) {
          nearest = d
          hit = { boneId: bone.id, handle }
        }
      }
    }
    return hit
  }

  /** Borrowed until the next render/load; pass directly to paintVertexWeights. */
  getDeformedVertices(partId: string) {
    const mesh = this.rig && getActivePartMesh(this.rig, partId)
    return mesh && (this.meshes.get(mesh) ?? this.meshes.get(partId))?.vertices
  }

  private partGeometry(part: RigPart) {
    return (this.meshes.get(part.mesh) ?? this.meshes.get(part.id))!
  }

  async loadRig(rig: MeshRig, taskDir: string) {
    if (this.disposed) throw new Error('PortraitRenderer is disposed')
    this.releaseRig()
    this.rig = rig
    this.camera = computeFramingCamera(rig, 'full_body', this.width, this.height)
    this.world = solveFK(rig)
    const controller = new AbortController()
    this.load = controller
    const files = new Set<string>()
    const rightArms = new Set<string>()
    const faceFiles = new Set<string>()
    for(const part of rig.parts) if(part.mesh.deform_mode==='face_cage') {
      faceFiles.add(part.file)
      for(const file of Object.values(part.variants)) if(file)faceFiles.add(file)
    }
    for (const part of rig.parts) {
      if (part.id === 'arm_R') rightArms.add(part.file)
      this.meshes.set(part.id, geometry(this.gl, part.mesh))
      files.add(part.file)
      for (const file of Object.values(part.variants)) if (file) files.add(file)
    }
    for (const group of rig.slot_groups ?? []) for (const option of group.options) {
      for (const [id, override] of Object.entries(option.parts)) {
        if (id === 'arm_R' && override.file) rightArms.add(override.file)
        if (override.file) {
          files.add(override.file)
          if (rig.parts.some(p=>p.id===id && p.mesh.deform_mode==='face_cage')) faceFiles.add(override.file)
        }
        if (override.mesh && !this.meshes.has(override.mesh)) {
          this.meshes.set(override.mesh, geometry(this.gl, override.mesh))
        }
      }
    }
    const sources=detailSources(rig.parts,rig.slot_groups)
    const required=new Set(files)
    const sizes=new Map<string,Vec2>()
    for(const p of rig.parts)if(p.underlay_file)files.add(p.underlay_file)
    for(const g of rig.slot_groups??[])for(const op of g.options)
      for(const ov of Object.values(op.parts))if(ov.underlay_file)files.add(ov.underlay_file)
    for (const [base,source] of sources) {
      files.add(source.file)
      if(faceFiles.has(base))faceFiles.add(source.file)
    }
    await Promise.all(Array.from(files, async file => {
      const relative = file.split('/').map(encodeURIComponent).join('/')
      const url = `/files/${encodeURIComponent(taskDir)}/export/${relative}`
      try {
        const response = await fetch(url, { signal: controller.signal })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const bitmap = await createImageBitmap(await response.blob(), { premultiplyAlpha: 'premultiply', imageOrientation: 'from-image' })
        try {
          if (controller.signal.aborted) return
          if(faceFiles.has(file)) {
            const profile=analyzeFaceTexture(bitmap)
            if(profile)this.faceProfiles.set(file,profile)
            else if(!required.has(file))throw new Error("HD face texture has no usable coverage")
          }
          if (rightArms.has(file)) {
            const joints = findArmJoints(bitmap)
            if (joints) this.armJoints.set(file, joints)
          }
          const gl = this.gl
          if (Math.max(bitmap.width, bitmap.height) > gl.getParameter(gl.MAX_TEXTURE_SIZE)) throw new Error('Image exceeds GPU texture size')
          const tex = gl.createTexture()
          if (!tex) throw new Error('Texture allocation failed')
          this.textures.set(file, tex)
          gl.bindTexture(gl.TEXTURE_2D, tex)
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
          // Bitmap row zero is the PNG's top row; the exporter gives those vertices v=0.
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, bitmap)
          // Filter premultiplied colors and coverage together at every preview scale.
          gl.generateMipmap(gl.TEXTURE_2D)
          const status = gl.getError()
          if (status !== gl.NO_ERROR) throw new Error(`WebGL texture upload failed (0x${status.toString(16)})`)
          sizes.set(file,[bitmap.width,bitmap.height])
        } finally { bitmap.close() }
      } catch (cause) {
        if (!controller.signal.aborted) {
          this.gl.deleteTexture(this.textures.get(file) ?? null)
          this.textures.delete(file)
          if(required.has(file))this.onTextureError?.(new Error(`Could not load ${url}: ${String(cause)}`))
        }
      }
    }))
    if(controller.signal.aborted)return
    this.details=resolveDetails(sources,sizes)
    this.hdProfiles=detailProfiles(this.faceProfiles,this.details.files)
  }

  // Explicit request only: readback stalls the GPU. Keep framing identical for both
  // draws, including during gestures where the preview normally zooms out.
  findGaps(inspection: Inspection) {
    const gl = this.gl, w = gl.drawingBufferWidth, h = gl.drawingBufferHeight
    const read = () => {
      const pixels = new Uint8Array(w*h*4)
      gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,pixels)
      return pixels
    }
    const saved = this.camera, options = {...this.lastOptions, inspection}
    const pose = inspection.sample.pose
    this.render(pose,options)
    const posed = read(), {zoom,panX,panY} = this.effectiveCamera()
    const [ox,oy] = this.characterOffset
    try {
      this.camera = {zoom, panX:panX-ox*zoom, panY:panY-oy*zoom}
      this.render()
      const sx = this.width/w, sy = this.height/h
      return enclosedGaps(read(),posed,w,h,Math.ceil(10/(sx*sy))).map(r=>({
        x:(r.x*sx-panX)/zoom, y:(r.y*sy-panY)/zoom, w:r.w*sx/zoom, h:r.h*sy/zoom,
      }))
    } finally {
      this.camera = saved
      this.render(pose,options)
    }
  }

  // Both pieces of art need their own vertex positions: closed lashes may
  // be drawn on a different baseline from open lashes on the same canvas.
  private faceLayers(part:RigPart,pose?:Pose):RigPart[] {
    if(part.mesh.deform_mode!=='face_cage' || !part.visible) return [part]
    let pair=this.faceMeshes.get(part.mesh)
    if(!pair) {
      const base={...refineFacePart(part).mesh}
      pair={base,variant:{...base}}
      this.faceMeshes.set(part.mesh,pair)
    }
    const alt=part.variants.closed || part.variants.open
    const mix=alt && this.textures.has(alt)?faceVariantMix(part,pose):0
    const out:RigPart[]=[]
    const insert=(mesh:Mesh,file:string,opacity:number)=>{
      if(!this.meshes.has(mesh))this.meshes.set(mesh,geometry(this.gl,mesh))
      const layer={...part,mesh,file}
      // The two independently deformed strokes overlap. Ordinary source-over
      // drops their combined opacity to 75% mid-blink, washing black ink grey.
      const lash=part.id.endsWith('_lashes') && part.variants.closed
      this.faceOpacity.set(layer,lash ? opacity*(2-opacity) : opacity)
      out.push(layer)
    }
    if(mix<1) insert(pair.base,part.file,1-mix)
    if(mix>0) insert(pair.variant,alt,mix)
    return out
  }

  /** The studio owns requestAnimationFrame. The uploaded mesh also supplies the overlay and brush. */
  render(pose?: Pose, options: OverlayOptions = {}) {
    const rig = this.rig
    if (!rig) return
    this.lastPose = pose
    this.lastOptions = options
    const gl = this.gl
    this.world = solveFK(rig, pose?.bones)
    const parts = resolveActiveParts(rig).sort((a,b)=>a.z_index-b.z_index)
    this.faceOpacity.clear()
    const sorted=faceEnabled(rig)?parts.flatMap(part=>this.faceLayers(part,pose)):parts
    for(const [i,part] of sorted.entries()) {
      const alt=part.variants.closed || part.variants.open
      if(alt && !this.textures.has(alt) && !this.faceOpacity.has(part))
        sorted[i]={...part,variants:{}}
    }
    // Compute landmarks from the original layer list, not the transient variant draws.
    const effectiveRig = { ...rig, parts, faceProfiles:rig.character_overrides?.hd_textures===false ? this.faceProfiles : this.hdProfiles }
    for (const part of sorted) {
      if (!part.visible) continue
      const g = this.partGeometry(part)
      deformPart(effectiveRig, part, this.world, pose, g.vertices)
      if (options.inspection?.corrected ?? (rig.character_overrides?.prevent_folds !== false))
        protectMesh(part.mesh, g.vertices)
      gl.bindBuffer(gl.ARRAY_BUFFER, g.position)
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, g.vertices)
    }
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight)
    gl.clearColor(0, 0, 0, 0)
    gl.clearStencil(0)
    gl.stencilMask(0xff)
    gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.useProgram(this.meshProgram)
    gl.uniform2f(this.uniforms.viewport, this.width, this.height)
    const camera = this.effectiveCamera()
    gl.uniform3f(this.uniforms.camera, camera.zoom, camera.panX, camera.panY)
    // Backing follows its owner's deformed geometry, behind the entire character.
    // This lets a forelock carry a seam patch without covering eyes or eyebrows.
    if(rig.character_overrides?.occlusion_underlays!==false)for(const part of sorted)
      if(part.visible && !part.clip_to && part.underlay_file && part.mesh.deform_mode==='lbs')
        this.drawPart(part,pose,1,0,part.underlay_file)
    for (const part of sorted) {
      if (!part.visible || part.clip_to) continue
      this.drawPart(part, pose)
      // Re-ink brows/lashes only where the fringe actually covered them.
      const fringe=part.id==='hair_bangs' && sorted.some(p=>p.visible && !p.clip_to && p.anime_overlay_alpha>0)
      if (part.clip_children || fringe) {
        gl.enable(gl.STENCIL_TEST)
        gl.stencilMask(0xff)
        gl.clear(gl.STENCIL_BUFFER_BIT)
        gl.stencilFunc(gl.ALWAYS, 1, 0xff)
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE)
        gl.colorMask(false, false, false, false)
        this.drawPart(part, pose, 1, .15)
        gl.colorMask(true, true, true, true)
        gl.stencilMask(0)
        gl.stencilFunc(gl.EQUAL, 1, 0xff)
        if(part.clip_children)for (const child of sorted)
          if (child.visible && child.clip_to === part.id) this.drawPart(child, pose)
        if(fringe)for (const overlay of sorted)
          if (overlay.visible && !overlay.clip_to && overlay.anime_overlay_alpha > 0)
            this.drawPart(overlay, pose, overlay.anime_overlay_alpha)
        gl.disable(gl.STENCIL_TEST)
      }
    }
    gl.disable(gl.BLEND)
    gl.bindVertexArray(null)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.composite)
    gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight)
    gl.useProgram(this.resolveProgram)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    this.drawOverlay(options, sorted)
  }

  faceStats(includeHead=false) {
    let vertices=0,flips=0
    const active=this.rig?resolveActiveParts(this.rig):[]
    const parts=this.faceOpacity.size ? Array.from(this.faceOpacity.keys()) : active
    if(includeHead && this.faceOpacity.size)parts.push(...active.filter(p=>p.mesh.deform_mode==="lbs" && headLayer(p.id)))
    for(const part of parts) {
      if(!part.visible || (part.mesh.deform_mode!=="face_cage" && !(includeHead && headLayer(part.id))))continue
      if(/_(iris|sclera)$/.test(part.id)&&eyeOpenness(part.id,this.lastPose)<=.08) continue
      const points=this.partGeometry(part).vertices
      vertices+=points.length/2
      const {flipped,invalid}=inspectMesh(part.mesh,points)
      flips+=flipped+invalid
    }
    return {vertices,flips}
  }

  private drawPart(part: RigPart, pose?: Pose, opacity = 1, cutoff = 0, underlay?:string) {
    const base = underlay ? this.textures.get(underlay) : this.texture(part.file)
    const weight=this.faceOpacity.get(part)
    if(weight!==undefined) opacity*=weight
    const variantFile = !underlay && weight===undefined && (part.variants.closed || part.variants.open)
    const variant = variantFile ? this.texture(variantFile) : base
    if (!base || !variant) return
    const eyeOpen = eyeOpenness(part.id, pose)
    const mouthOpen = pose?.mouthOpen ?? 0
    const smoothstep = (e0: number, e1: number, x: number) => {
      const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)))
      return t * t * (3 - 2 * t)
    }
    const mix = part.variants.closed
      ? closedLashMix(eyeOpen)
      : smoothstep(0.06, 0.32, mouthOpen)
    if (part.id.endsWith('_sclera') || part.id.endsWith('_iris')) {
      opacity *= smoothstep(0.08, 0.22, eyeOpen)
      if (opacity === 0) return
    }
    const gl = this.gl
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, base)
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, variant)
    gl.uniform1f(this.uniforms.variantMix, variantFile ? Math.min(1, Math.max(0, mix)) : 0)
    gl.uniform1f(this.uniforms.alphaMul, opacity)
    gl.uniform1f(this.uniforms.alphaCutoff, cutoff)
    const smile = weight===undefined && part.id === 'mouth' && pose?.mouthSmile
    if (smile) {
      const [x, y, width, height] = part.bounds
      const angle = part.lip_tilt_deg * Math.PI / 180
      const c = Math.cos(angle), s = Math.sin(angle)
      gl.uniform3f(this.uniforms.lipAxis, 2*c, 2*s*height/width,
        2*((x-part.pivot[0])*c + (y-part.pivot[1])*s)/width)
      gl.uniform2f(this.uniforms.smileUV, -s*height/width*.085*smile, c*.085*smile)
    } else {
      gl.uniform3f(this.uniforms.lipAxis, 0, 0, 0)
      gl.uniform2f(this.uniforms.smileUV, 0, 0)
    }
    const geometry = this.partGeometry(part)
    gl.bindVertexArray(geometry.vao)
    const joints = part.id === 'arm_R' && pose?.elbowR && this.armJoints.get(part.file)
    if (joints && pose?.elbowR) {
      const elbow = jointPosition(part.mesh, geometry.vertices, joints.elbow.uv)
      const wrist = jointPosition(part.mesh, geometry.vertices, joints.wrist.uv)
      if (elbow && wrist) {
        const angle = pose.wristR ?? 0
        gl.uniform4f(this.uniforms.wristTurn, ...wrist, Math.cos(angle), Math.sin(angle))
        gl.uniform4f(this.uniforms.elbowTurn, ...elbow, Math.cos(pose.elbowR), Math.sin(pose.elbowR))
        for (const side of [-1, 1]) {
          gl.uniform3f(this.uniforms.sleeve, joints.elbow.uv[1], joints.wrist.uv[1], side * joints.elbow.radius)
          gl.drawElements(gl.TRIANGLES, part.mesh.triangles.length, gl.UNSIGNED_INT, 0)
        }
        gl.uniform3f(this.uniforms.sleeve, 0, 0, 0)
        return
      }
    }
    gl.drawElements(gl.TRIANGLES, part.mesh.triangles.length, gl.UNSIGNED_INT, 0)
  }

  drawOverlay(options: OverlayOptions = {}, sorted = this.rig ? resolveActiveParts(this.rig).sort((a,b) => a.z_index - b.z_index) : []) {
    const ctx = this.ctx, rig = this.rig
    if (!ctx || !rig) return
    const { zoom, panX, panY } = this.effectiveCamera()
    ctx.save()
    ctx.setTransform(ctx.canvas.width / this.width, 0, 0, ctx.canvas.height / this.height, 0, 0)
    ctx.clearRect(0, 0, this.width, this.height)
    ctx.translate(panX, panY)
    ctx.scale(zoom, zoom)
    if (options.inspection?.gaps) {
      ctx.save()
      ctx.strokeStyle = '#ffbf3d'
      ctx.lineWidth = 1.5 / zoom
      const margin = 4/zoom
      for (const {x,y,w,h} of options.inspection.gaps)
        ctx.strokeRect(x-margin,y-margin,w+margin*2,h+margin*2)
      ctx.restore()
    }
    if (options.inspection?.highlight) {
      const {sample, corrected} = options.inspection
      const part = sorted.find(p => p.id === sample.partId)
      if (part?.visible) {
        const vertices = this.partGeometry(part).vertices
        const start = sample.triangle * 3
        ctx.save()
        ctx.beginPath()
        for (let i=0; i<3; ++i) {
          const k = 2 * part.mesh.triangles[start+i]
          ctx.lineTo(vertices[k],vertices[k+1])
        }
        ctx.closePath()
        ctx.lineWidth = 2.5 / zoom
        ctx.strokeStyle = corrected ? '#54e4ea' : '#ff765e'
        ctx.fillStyle = corrected ? 'rgba(84,228,234,.3)' : 'rgba(255,118,94,.3)'
        ctx.fill()
        ctx.stroke()
        ctx.restore()
      }
    }
    if (options.centerGuide) {
      ctx.strokeStyle = 'rgba(235,245,255,.6)'
      ctx.lineWidth = 1 / zoom
      ctx.setLineDash([5 / zoom, 4 / zoom])
      ctx.beginPath()
      ctx.moveTo(rig.canvas[0] / 2, -panY / zoom)
      ctx.lineTo(rig.canvas[0] / 2, (this.height - panY) / zoom)
      ctx.stroke()
      ctx.setLineDash([])
    }
    if (options.wireframe || options.heatmap) for (const part of sorted) {
      if(options.faceWire && part.mesh.deform_mode!=='face_cage' && !(options.headWire && headLayer(part.id)))continue
      if (!part.visible || (options.selectedPartId && part.id !== options.selectedPartId)) continue
      const verts = this.partGeometry(part).vertices
      const weights = options.heatmap && options.selectedPartId === part.id && options.selectedBoneId
        ? partWeights(part, options.selectedBoneId) : undefined
      if (!weights && !options.wireframe) continue
      const wire = new Path2D()
      const indices = part.mesh.triangles
      for (let i = 0; i < indices.length; i += 3) {
        const a = indices[i], b = indices[i + 1], c = indices[i + 2]
        const ax = verts[a*2], ay = verts[a*2+1], bx = verts[b*2], by = verts[b*2+1]
        const cx = verts[c*2], cy = verts[c*2+1]
        const path = weights ? new Path2D() : wire
        path.moveTo(ax, ay)
        path.lineTo(bx, by)
        path.lineTo(cx, cy)
        path.closePath()
        if (weights) {
          ctx.globalAlpha = .53
          ctx.fillStyle = triangleHeat(ctx, ax, ay, bx, by, cx, cy, weights[a], weights[b], weights[c])
          ctx.fill(path)
        }
        if (weights && options.wireframe) wire.addPath(path)
      }
      ctx.globalAlpha = 1
      if (options.wireframe) {
        ctx.strokeStyle = options.headWire && part.mesh.deform_mode==='lbs' ? 'rgba(255,191,102,.40)' : 'rgba(164,242,255,.55)'
        ctx.lineWidth = .8 / zoom
        ctx.stroke(wire)
      }
      if (weights) for (let i = 0; i < weights.length; i++) {
        ctx.fillStyle = heatColor(weights[i])
        ctx.beginPath()
        ctx.arc(verts[i*2], verts[i*2+1], 1.8 / zoom, 0, Math.PI * 2)
        ctx.fill()
      }
    }
    if (options.bones && this.world) for (const bone of rig.bones) {
      const m = this.world.get(bone.id)!
      const [x, y] = transformPoint(m, ...bone.head)
      const [tx, ty] = transformPoint(m, ...bone.tail)
      const dx = tx - x, dy = ty - y
      const length = Math.hypot(dx, dy)
      const width = Math.min(.18, 5 / (zoom * Math.max(length, 1)))
      const selected = bone.id === options.selectedBoneId
      ctx.strokeStyle = selected ? '#ffd35e' : bone.id === options.hoveredBoneId ? '#fff' : '#69dbea'
      ctx.fillStyle = selected ? 'rgba(255,195,70,.55)' : 'rgba(39,147,169,.45)'
      ctx.lineWidth = (selected ? 2 : 1.2) / zoom
      ctx.beginPath()
      ctx.moveTo(x, y)
      ctx.lineTo(x + .25 * dx - dy * width, y + .25 * dy + dx * width)
      ctx.lineTo(tx, ty)
      ctx.lineTo(x + .25 * dx + dy * width, y + .25 * dy - dx * width)
      ctx.closePath()
      ctx.fill()
      ctx.stroke()
      for (const [hx, hy] of [[x, y], [tx, ty]]) {
        ctx.beginPath()
        ctx.arc(hx, hy, 3 / zoom, 0, Math.PI * 2)
        ctx.fill()
        ctx.stroke()
      }
    }
    if (options.grabGuide) {
      const { from, to } = options.grabGuide
      ctx.strokeStyle = 'rgba(171,231,243,.8)'
      ctx.lineWidth = 1.25 / zoom
      ctx.setLineDash([4 / zoom, 4 / zoom])
      ctx.beginPath()
      ctx.moveTo(...from)
      ctx.lineTo(...to)
      ctx.stroke()
      ctx.setLineDash([])
      ctx.fillStyle = 'rgba(171,231,243,.25)'
      for (const point of [from, to]) {
        ctx.beginPath()
        ctx.arc(...point, 3.5 / zoom, 0, Math.PI * 2)
        ctx.fill()
        ctx.stroke()
      }
    }
    if (options.brush && options.brush.radius > 0) {
      ctx.strokeStyle = '#fff'
      ctx.lineWidth = 1.5 / zoom
      ctx.beginPath()
      ctx.arc(options.brush.x, options.brush.y, options.brush.radius, 0, Math.PI * 2)
      ctx.stroke()
    }
    ctx.restore()
  }

  private releaseRig() {
    this.load?.abort()
    for (const tex of this.textures.values()) this.gl.deleteTexture(tex)
    this.textures.clear()
    this.armJoints.clear()
    this.faceProfiles.clear()
    this.hdProfiles.clear()
    this.details=resolveDetails(new Map(),new Map())
    this.faceMeshes.clear()
    this.faceOpacity.clear()
    for (const g of this.meshes.values()) {
      this.gl.deleteVertexArray(g.vao)
      for (const buffer of [g.position, g.uv, g.indices]) this.gl.deleteBuffer(buffer)
    }
    this.meshes.clear()
    this.world = undefined
    this.rig = undefined
  }

  dispose() {
    if (this.disposed) return
    this.releaseRig()
    this.gl.deleteTexture(this.composite)
    this.gl.deleteProgram(this.meshProgram)
    this.gl.deleteProgram(this.resolveProgram)
    this.disposed = true
  }
}
