import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { makeContourMesh, makeRigMesh } from "../engine/rigMesh";
import { rigTargets } from "../engine/autoBinding";
import { MeshWorkshop } from "./MeshWorkshop";
import { WeightLockButton } from "./WeightLockButton";
import { paintWeightStroke, type PaintMode } from "../engine/skinning";
import { dragRigBoneHandle, invertAffine, solveRig, transformPoint } from "../engine/rigKinematics";
import { boneShapes, canvasToScreen, centerCamera, pickBone, RigRenderer, screenToCanvas, zoomAt } from "../engine/rigRenderer";
import type { BoneShape, RigCamera } from "../engine/rigRenderer";
import type { Affine, BonePose, Vec2 } from "../engine/rigTypes";
import type { RigEditorProps } from "./rigEditor";
import { useI18n } from "../i18n";
import "./RigStage.css";

type Props = RigEditorProps & { taskDir: string; active: boolean; displayedPose: RigEditorProps["pose"] };
type Handle = "pivot" | "tip";
type Drag =
  | { kind: "pan"; camera: RigCamera }
  | { kind: "setup"; bone: string; handle: Handle; start: Vec2 }
  | { kind:"paint"; last:Vec2 }
  | { kind:"stretch"; bone:string; axis:Vec2; initial:number }
  | { kind: "rotation" | "position"; bone: string; start: BonePose; parentInverse: Affine; pivot: Vec2; pivotScreen: Vec2; lastAngle: number | null; degrees: number };
interface Gesture { pointer: number; origin: Vec2; camera: RigCamera; dragging: boolean; action: Drag }

function handleAt(shapes: BoneShape[], point: Vec2, selected: string) {
  for (const shape of [...shapes].sort((a, b) => Number(b.id === selected) - Number(a.id === selected))) {
    for (const handle of ["pivot", "tip"] as const) {
      if (Math.hypot(shape[handle][0] - point[0], shape[handle][1] - point[1]) <= 8) return { shape, handle };
    }
  }
}

type BackdropKey = "gray" | "checker" | "night";
type OverlayKey = "bones" | "onion" | "ground" | "helpers";

export function RigStage(props: Props) {
  const { locale, t, engineText } = useI18n();
  const localeRef = useRef(locale);
  localeRef.current = locale;
  const backdropNames: Record<BackdropKey, string> = {
    gray: t("Dark Gray", "深灰"),
    checker: t("Checkerboard", "透明棋盘"),
    night: t("Wasteland Night", "废土暗夜"),
  };
  const overlayNames: Record<OverlayKey, string> = {
    bones: t("Bones", "骨骼"),
    onion: t("Onion Skin", "洋葱皮"),
    ground: t("Ground Shadow", "地面阴影"),
    helpers: t("Helper Bones", "辅助骨"),
  };

  const { project, clip, pose, time, bone, mode, tool, active } = props;
  const setup = mode === "setup";
  const container = useRef<HTMLDivElement>(null), surface = useRef<HTMLCanvasElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const following = useRef(true);
  const [painting,setPainting]=useState(false);
  const [meshOpen,openMesh]=useState(false);
  const [partId,setPartId]=useState(project.parts[0]?.id ?? "");
  const [radius,setRadius]=useState(45);
  const [paintMode,setPaintMode]=useState<PaintMode>("add");
  const paintPart=project.parts.find(p=>p.id===partId);
  function paint(from:Vec2,to:Vec2,checkpoint:boolean) {
    props.edit(draft=>{
      const part=draft.parts.find(p=>p.id===partId);
      if(!part || part.locked)return;
      if(!part.mesh) {
        const owner=draft.bones.find(b=>b.id===part.bone_id)!;
        try {
          part.mesh=makeContourMesh(part,images.get(part.file)!,owner);
          setFallback("");
        } catch(e) {
          part.mesh=makeRigMesh(part);
          const msg = engineText(e instanceof Error ? e.message : String(e));
          setFallback(part.id + t(" fell back to regular grid · ", " 使用规则网格 · ") + msg);
        }
      }
      paintWeightStroke({mesh:part.mesh,locked:false},bone.id,...from,...to,radius,.35,paintMode);
    },checkpoint);
  }
  const [renderer] = useState(() => new RigRenderer());
  const [viewport, setViewport] = useState<Vec2>([0, 0]);
  const [camera, setCamera] = useState<RigCamera>({ x: 0, y: 0, zoom: 1 });
  const [density, setDensity] = useState(window.devicePixelRatio);
  const [overlays, setOverlays] = useState({ bones: true, onion: false, ground: true, helpers: false });
  const [backdrop, setBackdrop] = useState<BackdropKey>("gray");
  const [images, setImages] = useState(new Map<string, HTMLImageElement>());
  const [fallback,setFallback]=useState("");
  const [textureMessage, setTextureMessage] = useState("");
  const files = JSON.stringify([...new Set(project.parts.map(p => p.file))].sort());
  useEffect(() => {
    let current = true;
    const paths: string[] = JSON.parse(files);
    const textures = new Map<string, HTMLImageElement>(), missing: string[] = [];
    setTextureMessage(localeRef.current === "zh-CN" ? "正在加载部件…" : "Loading parts…");
    Promise.all(paths.map(file => new Promise<void>(resolve => {
      const image = new Image();
      image.onload = () => { textures.set(file, image); resolve(); };
      image.onerror = () => { missing.push(file); resolve(); };
      image.src = "/files/" + encodeURIComponent(props.taskDir) + "/export/" + file.split("/").map(encodeURIComponent).join("/");
    }))).then(() => {
      if (!current) return;
      setImages(textures);
      setTextureMessage(missing.length
        ? (localeRef.current === "zh-CN" ? "部件读取失败 · " + missing.join("、") : "Failed to load parts · " + missing.join(", "))
        : "");
    });
    return () => { current = false; };
  }, [files, props.taskDir]);

  const [cw, ch] = project.canvas_size;
  useLayoutEffect(() => {
    const host = container.current;
    if (!host || !active) return;
    let previous: Vec2 | undefined;
    const measure = () => {
      const { width, height } = host.getBoundingClientRect();
      if (width <= 0 || height <= 0) return;
      const size: Vec2 = [width, height];
      if (!previous || width !== previous[0] || height !== previous[1]) {
        const old = previous;
        setViewport(size);
        if (following.current) setCamera(centerCamera([cw, ch], size));
        else if (old) setCamera(c => ({ ...c, x: c.x + (width - old[0]) / 2, y: c.y + (height - old[1]) / 2 }));
        previous = size;
      }
      setDensity(window.devicePixelRatio);
    };
    measure();
    const observer = new ResizeObserver(measure); observer.observe(host);
    window.addEventListener("resize", measure);
    return () => { observer.disconnect(); window.removeEventListener("resize", measure); };
  }, [active, cw, ch]);

  useLayoutEffect(() => {
    const canvas = surface.current;
    if (canvas && active) renderer.draw(canvas, {
      project, clip, pose: props.displayedPose, time, camera, viewport, textures: images,
      options: { ...overlays, setup, weightPart:painting ? partId : undefined, selected: bone.id, tool }
    });
  }, [active, bone.id, camera, clip, density, images, overlays, props.displayedPose, project, renderer, setup, time, tool, viewport, painting, partId]);

  useEffect(() => {
    const host = container.current;
    if (!host) return;
    const zoom = (event: WheelEvent) => {
      event.preventDefault();
      if (gesture.current) return;
      following.current = false;
      const rect = host.getBoundingClientRect();
      const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1;
      const screen: Vec2 = [event.clientX - rect.left, event.clientY - rect.top];
      setCamera(c => zoomAt(c, screen, Math.exp(-event.deltaY * units * .0015)));
    };
    host.addEventListener("wheel", zoom, { passive: false });
    return () => host.removeEventListener("wheel", zoom);
  }, []);

  useEffect(() => { gesture.current = null; }, [active, mode, tool, clip.name]);

  function pointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (gesture.current || event.button > 2) return;
    event.currentTarget.focus({ preventScroll: true });
    const rect = event.currentTarget.getBoundingClientRect();
    const origin: Vec2 = [event.clientX - rect.left, event.clientY - rect.top];
    let action: Drag;
    if (event.button === 1 || event.button === 2) {
      action = { kind: "pan", camera };
    } else if(setup && painting) {
      if(!paintPart?.visible || !images.has(paintPart.file) || paintPart.locked || paintPart.mesh?.locked_bones?.includes(bone.id))return;
      const pos=screenToCanvas(camera,origin);
      paint(pos,pos,true);action={kind:"paint",last:pos};
    } else {
      if (props.playing) props.scrub(time);
      const fk = solveRig(project, setup ? {} : pose);
      const shapes = boneShapes(project, fk, camera, setup).filter(s => overlays.helpers || !s.helper || s.id === bone.id);
      const handles = overlays.bones ? shapes : shapes.filter(s => s.id === bone.id);
      const hit = setup ? handleAt(handles, origin, bone.id) : undefined;
      const id = tool==="stretch" && !setup ? bone.id : hit?.shape.id ?? (overlays.bones ? pickBone(shapes, origin) : undefined) ?? bone.id;
      if (id !== bone.id) props.selectBone(id);
      const target = project.bones.find(b => b.id === id)!;
      if (setup) {
        if (!hit) return;
        action = { kind: "setup", bone: id, handle: hit.handle, start: [...target[hit.handle === "tip" ? "tip_canvas" : "pivot_canvas"]] };
      } else if(tool==="stretch"){
        const shape=shapes.find(s=>s.id===id)!;
        if(Math.hypot(origin[0]-shape.tip[0],origin[1]-shape.tip[1])>12)return;
        action={kind:"stretch",bone:id,axis:[shape.tip[0]-shape.pivot[0],shape.tip[1]-shape.pivot[1]],initial:pose[id]?.stretch ?? 1};
      } else {
        const parent = target.parent ? fk.poseWorld[target.parent] : { a: 1, b: 0, c: 0, d: 1, tx: project.root_canvas[0], ty: project.root_canvas[1] };
        const parentInverse = invertAffine(parent);
        const world = fk.poseWorld[id];
        const pivot = transformPoint(parentInverse, [world.tx, world.ty]);
        const start = transformPoint(parentInverse, screenToCanvas(camera, origin));
        const pivotScreen = canvasToScreen(camera, [world.tx, world.ty]);
        const atPivot = Math.hypot(origin[0] - pivotScreen[0], origin[1] - pivotScreen[1]) < 3;
        action = { kind: tool, bone: id, start: { ...pose[id] }, parentInverse, pivot, pivotScreen,
          lastAngle: atPivot ? null : Math.atan2(start[1] - pivot[1], start[0] - pivot[0]), degrees: 0 };
      }
    }
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    gesture.current = { pointer: event.pointerId, origin, camera, action, dragging: false };
  }

  function pointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = gesture.current;
    if (!drag || drag.pointer !== event.pointerId) return;
    const { action, origin } = drag;
    const rect = event.currentTarget.getBoundingClientRect();
    const screen: Vec2 = [event.clientX - rect.left, event.clientY - rect.top];
    const dx = screen[0] - origin[0], dy = screen[1] - origin[1];
    if (!drag.dragging) {
      if (Math.hypot(dx, dy) < 2) return;
      drag.dragging = true;
      if (action.kind !== "pan" && action.kind !== "paint" && (action.kind === "setup" || props.autoKey)) props.checkpoint();
    }
    if (action.kind === "pan") {
      following.current = false; setCamera({ ...action.camera, x: action.camera.x + dx, y: action.camera.y + dy });
    } else if(action.kind==="paint"){
      const pos=screenToCanvas(drag.camera,screen);paint(action.last,pos,false);action.last=pos;
    } else if(action.kind==="stretch"){
      const [x,y]=action.axis;
      props.changePose(action.bone,"stretch",Math.min(4,Math.max(.1,action.initial*(1+(dx*x+dy*y)/Math.max(1,x*x+y*y)))),false);
    } else if (action.kind === "setup") {
      const point: Vec2 = [action.start[0] + dx / drag.camera.zoom, action.start[1] + dy / drag.camera.zoom];
      props.edit(draft => dragRigBoneHandle(draft, action.bone, action.handle, point), false);
    } else if (action.kind === "position") {
      const m = action.parentInverse;
      props.changePose(action.bone, "position", [
        action.start.dx + (m.a * dx + m.c * dy) / drag.camera.zoom,
        action.start.dy + (m.b * dx + m.d * dy) / drag.camera.zoom
      ], false);
    } else {
      if (Math.hypot(screen[0] - action.pivotScreen[0], screen[1] - action.pivotScreen[1]) < 3) {
        action.lastAngle = null; return;
      }
      const [px, py] = transformPoint(action.parentInverse, screenToCanvas(drag.camera, screen));
      const angle = Math.atan2(py - action.pivot[1], px - action.pivot[0]);
      if (action.lastAngle === null) { action.lastAngle = angle; return; }
      const step = angle - action.lastAngle;
      action.degrees += Math.atan2(Math.sin(step), Math.cos(step)) * 180 / Math.PI;
      action.lastAngle = angle;
      props.changePose(action.bone, "rotation", action.start.rotationDeg + action.degrees, false);
    }
  }

  function center(fit: boolean) {
    following.current = fit; setCamera(centerCamera(project.canvas_size, viewport, fit));
  }

  return <section className="center rig-stage-panel" aria-label={t("Rig stage", "骨骼舞台")}>
    <div className="stage-tools">
      <div className="tools">{setup ? <><button aria-pressed={!painting} onClick={()=>setPainting(false)}>{t("Edit Bones", "调整骨柄")}</button><button aria-pressed={painting} onClick={()=>setPainting(true)}>{t("Paint Weights", "刷权重")}</button>
        <button disabled={props.busy} onClick={()=>openMesh(true)}>{t("Mesh & Weights", "网格与权重")}</button></> : <>
        <button aria-pressed={tool === "rotation"} onClick={() => props.setTool("rotation")}>{t("Rotate (R)", "旋转 (R)")}</button>
        <button aria-pressed={tool === "stretch"} onClick={props.toggleStretch}>{t("Bone Stretch", "骨骼拉伸")}</button>
        <button aria-pressed={tool === "position"} onClick={() => props.setTool("position")}>{t("Move (G)", "位移 (G)")}</button>
      </>}</div>
      <div className="tools"><output>{Math.round(camera.zoom * 100)}%</output>
        <button onClick={() => center(true)}>{t("Fit", "适配")}</button><button onClick={() => center(false)} title={t("100% native pixel scale", "原始像素比例")}>{t("Reset", "重置")}</button></div>
    </div>
    {meshOpen && <MeshWorkshop project={project} taskDir={props.taskDir} targets={rigTargets(project)}
      guides={project.bones.map(b=>({id:b.id,parent:b.parent,head:b.pivot_canvas,tail:b.tip_canvas}))}
      initialPart={painting?partId:bone.part_id} initialBone={bone.id} close={()=>openMesh(false)}
      apply={(id,mesh,binding)=>{
        props.edit(draft=>{draft.parts.find(p=>p.id===id)!.mesh=mesh;});
        setFallback("");setPartId(id);props.selectBone(binding);setPainting(true);openMesh(false);
      }}/>}
    {setup && painting && <div className="stage-tools"><label>{t("Part", "部件")} <select value={partId} onChange={e=>setPartId(e.target.value)}>{project.parts.map(p=><option key={p.id}>{p.id}</option>)}</select></label>
      <label>{t("Bone", "骨骼")} <select value={bone.id} onChange={e=>props.selectBone(e.target.value)}>{project.bones.map(b=><option key={b.id}>{b.id}</option>)}</select></label>
      <WeightLockButton mesh={paintPart?.mesh} boneId={bone.id} disabled={props.busy || !paintPart?.visible || paintPart.locked}
        change={mutate=>props.edit(draft=>mutate(draft.parts.find(p=>p.id===partId)!.mesh!))}/>
      <select aria-label={t("Brush mode", "笔刷模式")} value={paintMode} onChange={e=>setPaintMode(e.target.value as PaintMode)}>
        <option value="add">{t("Add", "增加")}</option>
        <option value="sub">{t("Subtract", "减少")}</option>
        <option value="smooth">{t("Smooth", "平滑")}</option>
      </select>
      <label>{t("Radius", "半径")} {radius}px <input type="range" min="8" max="160" value={radius} onChange={e=>setRadius(+e.target.value)}/></label></div>}
    <div ref={container} tabIndex={0} aria-label={t("Stage viewport", "舞台视图")} className={"stage rig-viewport " + backdrop} onPointerDown={pointerDown} onPointerMove={pointerMove}
      onContextMenu={e => e.preventDefault()} onLostPointerCapture={e => { if (gesture.current?.pointer === e.pointerId) gesture.current = null; }}>
      <canvas ref={surface} aria-label={t("2D skeletal animation preview", "二维骨骼动画预览")}/>
      {textureMessage && <div className="rig-texture-status" role="status">{textureMessage}</div>}
      {setup && painting && !textureMessage && fallback && paintPart?.mesh && fallback.startsWith(partId+" ") &&
        <div className="rig-texture-status" role="status">{fallback}</div>}
    </div>
    <div className="overlay-tools">
      {(Object.keys(overlayNames) as OverlayKey[]).map(k => <button key={k} disabled={k === "onion" && setup}
        aria-pressed={overlays[k]} onClick={() => setOverlays(o => ({ ...o, [k]: !o[k] }))}>{overlayNames[k]}</button>)}
      <select aria-label={t("Stage backdrop", "舞台背景")} value={backdrop} onChange={e => setBackdrop(e.target.value as BackdropKey)}>
        {(Object.entries(backdropNames) as [BackdropKey, string][]).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
      </select>
    </div>
  </section>;
}
