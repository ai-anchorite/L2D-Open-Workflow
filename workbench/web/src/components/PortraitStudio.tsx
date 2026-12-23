import { useEffect, useRef, useState, type PointerEvent } from "react";
import { api } from "../api/client";
import type { PhysicsInput } from "../engine/physics";
import { PortraitPlayback } from "../engine/portraitPlayback";
import { performances, type PerformanceId } from "../engine/performances";
import { faceControls, expressionOffsets, setFaceControls } from "../engine/faceSettings";
import { PerformanceBar } from "./PerformanceBar";
import { PortraitRecorder } from "./PortraitRecorder";
import { DeformationPanel } from "./DeformationPanel";
import type { Inspection } from "../engine/deformationAudit";
import { activeOption, activeOverrides, resolveActiveParts, dragBoneHandle, paintWeightStroke } from "../engine/skinning";
import { FaceWorkshop } from "./FaceWorkshop";
import { MeshWorkshop } from "./MeshWorkshop";
import { WeightLockButton } from "./WeightLockButton";
import type { Asset, MeshRig, Pose, Vec2 } from "../engine/types";
import { computeFramingCamera, PortraitRenderer, type OverlayOptions } from "../engine/webglRenderer";
import { OutlineSidebar } from "./OutlineSidebar";
import { TuningPanel, type Brush } from "./TuningPanel";
import { PartsGalleryModal } from "./PartsGalleryModal";
import { useI18n } from "../i18n";

type Mode = "preview" | "bones" | "weights";
type FrameKey = "dialogue_bust" | "face_closeup" | "full_body" | "fit";
type LayerKey = "wireframe" | "bones" | "heatmap" | "centerGuide";
type Flags = Record<LayerKey, boolean>;
const clean: Flags = {wireframe:false,bones:false,heatmap:false,centerGuide:false};
type Snapshot = {rig:MeshRig; version:number};
type GrabDrag = {type:"grab"; boneId:string; anchor:Vec2; start:Vec2; screen:Vec2};
type Drag = GrabDrag | {type:"pan"|"place"; x:number; y:number} | {type:"bone"; boneId:string; handle:"head"|"tail"} | {type:"paint"; cx:number; cy:number};
type Props = {asset:Asset;active:boolean;notify:(msg:string)=>void};

export function PortraitStudio({asset,active,notify}:Props) {
  const { locale, t, sample } = useI18n();
  const localeRef = useRef(locale);
  localeRef.current = locale;
  const modes: Record<Mode, string> = { preview: t("Preview", "交互预览"), bones: t("Edit Bones", "拖骨编辑"), weights: t("Paint Weights", "权重涂刷") };
  const frames: Record<FrameKey, string> = { dialogue_bust: t("Bust", "半身"), face_closeup: t("Close-up", "特写"), full_body: t("Full", "全身"), fit: t("Fit", "适配") };
  const layers: Record<LayerKey, string> = { wireframe: t("Wireframe", "三角网格"), bones: t("Bones", "骨骼"), heatmap: t("Heatmap", "权重热图"), centerGuide: t("Centerline", "中心线") };

  const rigRef = useRef<MeshRig | null>(null), renderer = useRef<PortraitRenderer | null>(null);
  const playback = useRef<PortraitPlayback | null>(null), pose = useRef<Pose | undefined>(undefined);
  const stage = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null), overlayCanvas = useRef<HTMLCanvasElement>(null);
  const [rev,setRev] = useState(0), [error,setError] = useState(""), [attempt,retry] = useState(0);
  const [partId,setPart] = useState(""), [boneId,setBone] = useState("");
  const [mode,setMode] = useState<Mode>("preview"), [flags,setFlags] = useState(clean);
  const [leftTool,setLeftTool] = useState<"grab"|"place">("grab");
  const [grabbed,setGrabbed] = useState("");
  const [charOffset,setCharOffset] = useState<Vec2>([0,0]);
  const displaced = charOffset[0] !== 0 || charOffset[1] !== 0;
  const [gallery,setGallery] = useState(false);
  const [faceOpen,openFace]=useState(false);
  const [meshOpen,openMesh] = useState(false);
  const [autoFrame,setAutoFrame] = useState(true);
  const [audit,setAudit] = useState(false);
  const [inspection,setInspection] = useState<Inspection>();
  const manual = useRef(clean);
  const [backdrop,setBackdrop] = useState("dark"), [demo,setDemo] = useState(false), [auto,setAuto] = useState(false), [freezeEdit,setFreezeEdit] = useState(true);
  const [brush,setBrush] = useState<Brush>({mode:"add",radius:65,strength:.25});
  const [fps,setFps] = useState(0), [busy,setBusy] = useState(false);
  const history = useRef({past:[] as Snapshot[], future:[] as Snapshot[], version:0, saved:0, serial:0});
  const gesture = useRef<"idle"|"start"|"edited">("idle");
  const drag = useRef<Drag | null>(null), ring = useRef<OverlayOptions["brush"]>(undefined);
  const pointer = useRef<PhysicsInput>({pointerX:0,pointerY:0});
  const request = useRef(false), rebuilding = useRef(false);
  const live = useRef({active,demo,mode,freezeEdit,options:{} as OverlayOptions});
  live.current = {active,demo,mode,freezeEdit,options:{...flags,inspection,autoFrame,selectedPartId:partId,selectedBoneId:boneId}};
  const rig = rigRef.current, h = history.current;
  const dirty = h.version !== h.saved;
  const refresh = () => setRev(v=>v+1);
  function playSequence(ids: PerformanceId[]) {
    if (!playback.current) return;
    setInspection(undefined);
    if (ids.length) {
      tool("preview");
      setDemo(false);
    }
    playback.current.play(ids);
    refresh();
  }
  function selectBone(id:string, currentPart=partId) {
    setBone(id);
    const parts = rigRef.current ? resolveActiveParts(rigRef.current) : [];
    const eligible = parts.filter(p=>!p.locked && p.mesh.deform_mode==="lbs" && p.mesh.bone_ids.includes(id));
    if (!eligible.some(p=>p.id===currentPart)) setPart(eligible[0]?.id ?? "");
  }
  function tool(next:Mode) {
    if(next===mode) return;
    setAudit(false);
    setInspection(undefined);
    if (next !== "preview") playback.current?.play([]);
    end();
    if(mode==="preview") manual.current=flags;
    setFlags({...manual.current,...(next==="bones"?{bones:true}:next==="weights"?{bones:true,wireframe:true,heatmap:true}:{})});
    if(next==="weights") selectBone(boneId);
    ring.current=undefined; setMode(next);
  }
  function install(next:MeshRig, preserve:boolean) {
    const view=renderer.current!;
    setInspection(undefined);
    end();
    if (!preserve) place([0,0]);
    const camera={...view.camera};
    rigRef.current=next;
    const player = new PortraitPlayback(next);
    if (preserve && playback.current) {
      player.speed = playback.current.speed;
      player.loop = playback.current.loop;
    }
    playback.current=player;
    pose.current=undefined;
    const loading=view.loadRig(next,asset.task_dir);
    if(preserve) view.camera=camera;
    else view.camera=computeFramingCamera(next,"dialogue_bust",stage.current!.clientWidth,stage.current!.clientHeight);
    const bone=next.bones.find(b=>b.id===boneId) ?? next.bones.find(b=>b.chain_id) ?? next.bones[0];
    selectBone(bone?.id ?? "");
    if(mode!=="weights" && next.parts.some(p=>p.id===partId)) setPart(partId);
    refresh();
    return loading;
  }
  useEffect(()=>{
    let closed=false, frame=0, observer:ResizeObserver | undefined;
    let view:PortraitRenderer | undefined;
    const box=stage.current!;
    function zoom(e:WheelEvent) {
      if(!view) return;
      e.preventDefault();
      const rect=box.getBoundingClientRect(), x=e.clientX-rect.left,y=e.clientY-rect.top;
      const [cx,cy]=view.screenToCanvas(x,y);
      const z=Math.max(.025,Math.min(12,view.camera.zoom*Math.exp(-e.deltaY*.0015)));
      const [ox,oy]=view.characterOffset;
      view.camera={zoom:z,panX:x-(cx+ox)*z,panY:y-(cy+oy)*z};
    }
    box.addEventListener("wheel",zoom,{passive:false});
    async function start() {
      const model=await api.getMeshRig(asset.id);
      if(closed) return;
      view=new PortraitRenderer(canvas.current!,overlayCanvas.current!,e=>notify((localeRef.current === "zh-CN" ? "纹理读取失败 · " : "Failed to load texture · ")+e.message));
      renderer.current=view;
      view.resize(box.clientWidth,box.clientHeight);
      await install(model,false);
      if(closed) return;
      observer=new ResizeObserver(()=>view?.resize(box.clientWidth,box.clientHeight));
      observer.observe(box);
      let last=0,sample=0,count=0,lastProgress=0;
      const demoInput:PhysicsInput={};
      function tick(now:number) {
        if(closed) return;
        if(live.current.active && rigRef.current && playback.current) {
          const current=rigRef.current, p=current.motion_params;
          const isEditing = live.current.mode !== "preview";
          const held = drag.current;
          const grab = held?.type === "grab" && !isEditing ? held : null;
          const cursor = grab && view!.screenToCanvas(...grab.screen);
          const options=live.current.options;
          options.grabGuide = grab && cursor ? {from:grab.anchor, to:cursor} : undefined;
          if (options.inspection) {
            pose.current = options.inspection.sample.pose;
          } else if (isEditing && live.current.freezeEdit) {
            pose.current = undefined;
          } else {
            let input=pointer.current;
            if(live.current.demo) {
              const t=now/1000, radians=Math.PI/180;
              demoInput.yaw=Math.sin(t*1.3)*p.head_yaw_max*radians;
              demoInput.pitch=Math.sin(t*.83)*p.head_pitch_max*radians;
              demoInput.roll=Math.sin(t*.97)*p.head_roll_max*radians;
              demoInput.gazeX=Math.sin(t*1.5); demoInput.gazeY=Math.cos(t*.8);
              input=demoInput;
            }
            if (grab && cursor) input = {pointerX:0, pointerY:0,
              grab:{boneId:grab.boneId, dx:cursor[0]-grab.start[0], dy:cursor[1]-grab.start[1]}};
            input.overrides=expressionOffsets(current);
            input.faceControls=faceControls(current);
            const waist=p.waist_wave_enabled;
            if(live.current.demo) p.waist_wave_enabled=true;
            const player = playback.current;
            const wasPlaying = player.current && !player.paused;
            pose.current=player.update(last ? (now-last)/1000 : 1/60,input);
            if (wasPlaying && (!player.current || now-lastProgress > 48)) {
              lastProgress=now;
              refresh();
            }
            p.waist_wave_enabled=waist;
          }
          options.brush=live.current.mode==="weights"?ring.current:undefined;
          view!.render(pose.current,options);
          if(!sample) sample=now;
          count++;
          if(now-sample>=750) { setFps(Math.round(count*1000/(now-sample))); count=0; sample=now; }
          last=now;
        } else {last=0;sample=0;count=0;}
        frame=requestAnimationFrame(tick);
      }
      frame=requestAnimationFrame(tick);
    }
    start().catch(e=>{if(!closed) setError(String(e));});
    return ()=>{closed=true;cancelAnimationFrame(frame);observer?.disconnect();box.removeEventListener("wheel",zoom);
      view?.dispose();renderer.current=null;playback.current=null;rigRef.current=null;};
  },[asset.id,asset.task_dir,attempt,notify]);
  function checkpoint() {
    h.past.push({rig:structuredClone(rigRef.current!),version:h.version});
    if(h.past.length>40) h.past.shift();
    h.future.length=0;
  }
  function edit(fn:()=>void) {
    if(!rigRef.current || rebuilding.current) return;
    setInspection(undefined);
    if(gesture.current!=="edited") checkpoint();
    if(gesture.current==="start") gesture.current="edited";
    fn(); playback.current?.refreshPose(); h.version=++h.serial; refresh();
  }
  function travel(redo:boolean) {
    if(!rig || rebuilding.current) return;
    const source=redo?h.future:h.past, target=redo?h.past:h.future;
    const snap=source.pop(); if(!snap) return;
    target.push({version:h.version,rig:structuredClone(rig)});
    end();
    h.version=snap.version;
    install(snap.rig,true).catch(e=>notify(String(e)));
  }
  async function persist(rebuild=false) {
    if(!rig || request.current) return;
    request.current=true; rebuilding.current=rebuild; setBusy(true);
    const version=h.version;
    try {
      if(rebuild) {
        const next=await api.previewMesh(asset.id);
        const missing=rig.bones.filter(b=>!next.bones.some(n=>n.id===b.id));
        const detail = missing.length
          ? t(`Missing ${missing.length} existing bone(s), including ${missing.slice(0,5).map(b=>b.id).join(", ")}.\n`,
              `缺少 ${missing.length} 根现有骨骼，包括 ${missing.slice(0,5).map(b=>b.id).join("、")}。\n`)
          : "";
        if (!window.confirm(t(
            `Default mesh has ${next.bones.length} bones. ${detail}This will replace the bones, weights, and tuning in the editor. You can undo, and nothing is written to disk until you save.\nLoad this preview?`,
            `默认网格共 ${next.bones.length} 根骨骼。${detail}将替换编辑器中的骨骼、权重和调校。可以撤销，只有保存调校才会写入文件。\n载入此预览吗？`
          ))) return;
        checkpoint(); h.version=++h.serial;
        await install(next,true);
      } else {
        await api.putMeshRig(asset.id,rig);
        h.saved=version;
      }
      notify(rebuild
        ? t("Loaded default mesh preview (undoable, not yet saved)", "已载入默认网格预览，可撤销，尚未保存")
        : t("Portrait tuning saved", "立绘调校已保存"));
    } catch(e) {notify(t("Action failed · ", "操作失败 · ")+String(e));}
    finally {request.current=false; rebuilding.current=false;setBusy(false);refresh();}
  }
  useEffect(()=>{
    if(!active) return;
    function shortcut(e:KeyboardEvent) {
      if(e.isComposing || e.altKey || gallery || meshOpen || faceOpen) return;
      if(!(e.ctrlKey || e.metaKey)) {
        if (e.repeat || e.shiftKey || mode !== "preview" || e.defaultPrevented ||
          e.target instanceof HTMLElement && (e.target.isContentEditable || e.target.closest("input,textarea,select,dialog"))) return;
        if (/^[1-8]$/.test(e.key)) playSequence([performances[Number(e.key)-1].id]);
        else if (e.key === "Escape" && (inspection || playback.current?.current)) playSequence([]);
        else return;
        e.preventDefault();
        return;
      }
      const k=e.key.toLowerCase();
      if(k==="s") {e.preventDefault();void persist();return;}
      if(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if(k==="z" || k==="y") {e.preventDefault();travel(k==="y" || e.shiftKey);}
    }
    window.addEventListener("keydown",shortcut);
    return ()=>window.removeEventListener("keydown",shortcut);
  });
  function framing(k:FrameKey) {
    if(!rig || !renderer.current || !stage.current) return;
    const w=stage.current.clientWidth,ht=stage.current.clientHeight;
    if(k==="fit") {
      const z=Math.min(w/rig.canvas[0],ht/rig.canvas[1]);
      renderer.current.camera={zoom:z,panX:(w-z*rig.canvas[0])/2,panY:(ht-z*rig.canvas[1])/2};
    } else renderer.current.camera=computeFramingCamera(rig,k,w,ht);
    renderer.current.render(pose.current, live.current.options);
  }
  function point(e:PointerEvent<HTMLDivElement>):Vec2 {
    const r=e.currentTarget.getBoundingClientRect();
    return [e.clientX-r.left,e.clientY-r.top];
  }
  const parts = rig ? resolveActiveParts(rig) : [];
  const part=parts.find(p=>p.id===partId), bone=rig?.bones.find(b=>b.id===boneId);
  function selectSlot(groupId:string, optionId:string) {
    const group = rig?.slot_groups?.find(g => g.id === groupId);
    if (!rig || !group || activeOption(rig,group)?.id === optionId) return;
    edit(() => { (rig.active_slots ??= {})[groupId] = optionId; });
    renderer.current?.render(pose.current, live.current.options);
  }
  function selectPart(id:string) {
    setPart(id);
    const mesh = parts.find(p => p.id === id)?.mesh;
    if (mesh && !mesh.bone_ids.includes(boneId)) setBone(mesh.bone_ids[0]);
  }
  function inspect(value?:Inspection) {
    if (value) {
      playSequence([]);
      setDemo(false);
      selectPart(value.sample.partId);
    }
    setInspection(value);
  }
  const weightLocked=part?.mesh.locked_bones?.includes(boneId);
  function paint(x0:number,y0:number,x1:number,y1:number,altSub=false) {
    if(rig && part && part.visible && !part.locked && !weightLocked && part.mesh.deform_mode==="lbs" && bone)
      edit(()=>paintWeightStroke(part,bone.id,x0,y0,x1,y1,brush.radius,brush.strength,altSub?"sub":brush.mode,renderer.current!.getDeformedVertices(part.id),rig.bones));
  }
  function down(e:PointerEvent<HTMLDivElement>) {
    const view=renderer.current; if(!view || !rig || !e.isPrimary) return;
    const [x,y]=point(e), [cx,cy]=view.screenToCanvas(x,y);
    if(e.button===1 || e.button===2 || (inspection && e.button===0)) drag.current={type:"pan",x,y};
    else if(e.button===0 && mode==="preview") {
      if (playback.current?.current) playSequence([]);
      if (leftTool==="place" || e.shiftKey) drag.current={type:"place",x,y};
      else {
        const hit=view.pickGrabTarget(x,y);
        if(hit) {
          drag.current={type:"grab",boneId:hit.boneId,anchor:hit.anchor,start:[cx,cy],screen:[x,y]};
          setGrabbed(hit.boneId);
        } else drag.current={type:"pan",x,y};
      }
    }
    else if(e.button===0 && mode==="bones") {
      const hit=view.pickBoneHandle(x,y,10,boneId); if(!hit) return;
      selectBone(hit.boneId); drag.current={type:"bone",...hit};
    } else if(e.button===0 && mode==="weights" && !weightLocked) drag.current={type:"paint",cx,cy};
    else return;
    gesture.current="start";
    e.preventDefault();e.currentTarget.setPointerCapture(e.pointerId);
    if(drag.current.type==="paint") paint(cx,cy,cx,cy,e.altKey);
  }
  function move(e:PointerEvent<HTMLDivElement>) {
    const view=renderer.current;if(!view || !rig || !e.isPrimary) return;
    const [x,y]=point(e), [cx,cy]=view.screenToCanvas(x,y);
    pointer.current.pointerX=2*x/e.currentTarget.clientWidth-1;
    pointer.current.pointerY=2*y/e.currentTarget.clientHeight-1;
    if(mode==="weights") ring.current={x:cx,y:cy,radius:brush.radius};
    const d=drag.current;
    if(d?.type==="grab") d.screen=[x,y];
    if(d?.type==="place") {
      const [ox,oy]=view.characterOffset;
      place([ox+(x-d.x)/view.camera.zoom, oy+(y-d.y)/view.camera.zoom]);
      d.x=x; d.y=y;
    }
    if(d?.type==="pan") {view.camera.panX+=x-d.x;view.camera.panY+=y-d.y;d.x=x;d.y=y;}
    if(d?.type==="bone") edit(()=>dragBoneHandle(rig,d.boneId,d.handle,cx,cy,auto,pose.current));
    if(d?.type==="paint") {paint(d.cx,d.cy,cx,cy,e.altKey); d.cx=cx; d.cy=cy;}
  }
  function place(offset:Vec2) {
    if(renderer.current) renderer.current.characterOffset=offset;
    setCharOffset(offset);
  }
  function end() {
    drag.current=null;
    gesture.current="idle";
    setGrabbed("");
  }
  useEffect(()=>{
    if (!active) end();
    window.addEventListener("blur",end);
    return ()=>window.removeEventListener("blur",end);
  },[active]);
  return <main className="studio" data-revision={rev}><div className="studio-title"><div><small>{t("Portrait Studio / A", "立绘工作室 / A")}</small><h1>{sample(asset.title)}</h1></div>
    <span className={dirty?"dirty":"muted"}>{dirty ? t("● Unsaved", "● 未保存") : t("Synced", "已同步")}</span>
    <button disabled={busy || !rig?.parts.some(p=>p.mesh.deform_mode==="face_cage")} onClick={()=>openFace(true)}>{t("Face Deform", "面部变形")}</button>
    <button disabled={!rig || busy} onClick={()=>openMesh(true)}>{t("Mesh & Weights", "网格与权重")}</button>
    <button disabled={!rig || busy} aria-pressed={audit} onClick={()=>{
      tool("preview"); setInspection(undefined); setAudit(!audit);
    }}>{t("Deform Audit", "变形检查")}</button>
    <button disabled={!h.past.length || busy} onClick={()=>travel(false)}>{t("Undo", "撤销")}</button><button disabled={!h.future.length || busy} onClick={()=>travel(true)}>{t("Redo", "重做")}</button>
    <button disabled={busy || !rig} className="primary" onClick={()=>persist()}>{t("Save Tuning", "保存调校")}</button></div>
    <div className="columns">{rig ? <OutlineSidebar rig={rig} partId={partId} boneId={boneId} selectPart={selectPart} selectBone={selectBone} edit={edit}/> : <aside/>}
    <section className="center"><div className="stage-tools"><div className="tools modes">{(Object.keys(modes) as Mode[]).map(k=><button key={k} aria-pressed={mode===k} onClick={()=>tool(k)}>{modes[k]}</button>)}</div>
      <div className="tools">
        {mode==="weights" && <WeightLockButton mesh={part?.mesh} boneId={boneId}
          disabled={busy || !part?.visible || part.locked} change={mutate=>edit(()=>mutate(part!.mesh))}/>}
        <button disabled={!rig} onClick={()=>setGallery(true)}>{t(`Parts Gallery (${parts.length})`, `拆件图鉴 (${parts.length})`)}</button>
        {rig && mode === "preview" && <PortraitRecorder canvas={canvas} active={active} notify={notify}/>}
      </div>
      <div className="tools">{(Object.keys(frames) as FrameKey[]).map(k=><button key={k} onClick={()=>framing(k)}>{frames[k]}</button>)}</div></div>
      <div className={'stage '+backdrop+(grabbed?' grabbing':'')} ref={stage} onPointerDown={down} onPointerMove={move} onLostPointerCapture={end} onPointerUp={end} onPointerCancel={end}
        onPointerLeave={()=>{ring.current=undefined;pointer.current.pointerX=0;pointer.current.pointerY=0;}} onContextMenu={e=>e.preventDefault()}>
        <canvas ref={canvas} aria-label={t("Portrait stage", "立绘舞台")}/><canvas ref={overlayCanvas} aria-hidden="true"/>
        {(!rig || error) && <div className="stage-message">{error || t("Loading portrait…", "正在载入立绘…")}{error && <button onClick={()=>{setError("");retry(v=>v+1);}}>{t("Retry", "重试")}</button>}</div>}</div>
      {mode === "preview" && playback.current && <PerformanceBar current={playback.current.current}
        progress={playback.current.progress} speed={playback.current.speed} loop={playback.current.loop}
        autoFrame={autoFrame} onFrame={setAutoFrame}
        paused={playback.current.paused} onPlay={id=>playSequence([id])} onStop={()=>playSequence([])}
        onPause={()=>{const player=playback.current!; player.paused=!player.paused; refresh();}}
        onSeek={seconds=>{playback.current!.seek(seconds); refresh();}}
        onLoop={loop=>{playback.current!.loop=loop; refresh();}}
        onSpeed={speed=>{playback.current!.speed=speed; refresh();}}/>}
      <div className="tools overlay-tools">{(Object.keys(layers) as LayerKey[]).map(k=><button key={k} aria-pressed={flags[k]} onClick={()=>setFlags({...flags,[k]:!flags[k]})}>{layers[k]}</button>)}
        {mode !== "preview" && <button aria-pressed={freezeEdit} onClick={()=>setFreezeEdit(v=>!v)}>{freezeEdit ? t("Freeze Pose: On", "编辑冻结: 开") : t("Freeze Pose: Off", "编辑冻结: 关")}</button>}
        <select aria-label={t("Stage backdrop", "舞台背景")} value={backdrop} onChange={e=>setBackdrop(e.target.value)}>
          <option value="dark">{t("Dark Gray", "深灰")}</option>
          <option value="checker">{t("Checkerboard", "透明棋盘")}</option>
          <option value="bridge">{t("Bridge Blue", "舰桥蓝")}</option>
        </select>
        {mode==="preview" && <div className="preview-tools">
          <button aria-pressed={leftTool==="grab"} onClick={()=>{end();setLeftTool("grab");}}>{t("LMB: Grab", "左键: 抓扯互动")}</button>
          <button aria-pressed={leftTool==="place"} title={t("Shift + LMB also moves the character", "Shift + 左键也可移动角色")} onClick={()=>{end();setLeftTool("place");}}>{t("LMB: Move", "左键: 移动角色")}</button>
          <button disabled={!displaced} onClick={()=>place([0,0])}>{t("Reset Pos", "站位归位")}</button>
        </div>}</div>
      <footer><span>{fps} FPS</span><span>{parts.reduce((sum,p)=>sum+(p.visible?p.mesh.vertices.length/2:0),0)} {t("verts", "顶点")}</span>
        {inspection ? <span>{inspection.corrected ? t("Corrected", "修正后") : t("Original", "原始")} · {inspection.sample.partId} · {inspection.sample.seconds.toFixed(2)}{t("s", " 秒")}</span>
          : grabbed ? <span>{t("Grab", "抓扯")}: {grabbed}</span> : displaced && <span>{t("Offset", "站位偏移")}: {charOffset.map(n=>Math.round(n)>0?"+"+Math.round(n):Math.round(n)).join(", ")} px</span>}
        <small>{t("Scroll to zoom · RMB / MMB to pan", "滚轮缩放 · 右键 / 中键平移")}</small></footer>
    </section>{rig && audit ? <DeformationPanel key={h.version} rig={rig} inspection={inspection} inspect={inspect}
      checkGaps={value=>{if(renderer.current) inspect({...value,gaps:renderer.current.findGaps(value)});}}
      close={()=>{inspect();setAudit(false);}} enable={enabled=>edit(()=>{rig.character_overrides.prevent_folds=enabled;})}/>
      : rig ? <TuningPanel selectSlot={selectSlot} rig={rig} part={rig.parts.find(p=>p.id===partId)} bone={bone} edit={edit} brush={brush} setBrush={setBrush} demo={demo} playSequence={playSequence} setDemo={enabled=>{if(enabled) playSequence([]); setDemo(enabled);}}
      auto={auto} setAuto={setAuto} busy={busy} rebuild={()=>persist(true)} begin={()=>{gesture.current="start";}} end={()=>{gesture.current="idle";}}/> : <aside/>}</div>
    {faceOpen && rig && <FaceWorkshop taskDir={asset.task_dir} rig={rig} close={()=>openFace(false)}
      apply={(settings,yaw,pitch,detail,underlay,controls,head)=>{
        edit(()=>{
          rig.character_overrides.face_deformers=settings;
          if(head!==undefined)rig.character_overrides.head_turn=head;
          if(detail!==undefined)rig.character_overrides.hd_textures=detail;
          if(underlay!==undefined)rig.character_overrides.occlusion_underlays=underlay;
          rig.motion_params.head_yaw_max=yaw;
          rig.motion_params.head_pitch_max=pitch;
          if(controls)setFaceControls(rig,controls);
        });
        openFace(false);setAudit(false);tool("preview");
        notify(t("Face deformation applied (undoable). Save tuning to write to disk.", "面部变形已应用，可撤销。保存调校后写入。"));
      }}/>}
    {meshOpen && rig && <MeshWorkshop project={rig} taskDir={asset.task_dir} guides={rig.bones} initialPart={partId} initialBone={boneId}
      targets={parts.filter(p=>p.visible && !p.locked && p.mesh.deform_mode==="lbs").map(p=>({
        id:p.id,file:p.file,bounds:p.bounds,mesh:p.mesh,primary:p.mesh.bone_ids[0],suggested:p.mesh.bone_ids
      }))} close={()=>openMesh(false)} apply={(id,mesh,binding)=>{
        const base=rig.parts.find(p=>p.id===id)!;
        const owner=activeOverrides(rig).map(slot=>slot[id]).reverse()
          .find(ov=>ov?.mesh || ov?.file || ov?.bounds) ?? base;
        edit(()=>{owner.mesh=mesh;});
        openMesh(false);
        // Rebuild the GPU vertex/index buffers for the new topology, including slot variants.
        void install(rig,true).catch(e=>notify(String(e)));
        setPart(id);setBone(binding);
        notify(t(`${id} updated (undoable). Save tuning to write to disk.`, `${id} 已更新，可撤销。保存调校后写入。`));
      }}/>}
    {gallery && rig && <PartsGalleryModal rig={rig} taskDir={asset.task_dir} selectSlot={selectSlot}
      selectPart={selectPart} close={()=>setGallery(false)}/>}</main>;
}
