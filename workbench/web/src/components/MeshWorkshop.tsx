import {useEffect, useMemo, useRef, useState} from "react";
import {adaptiveGeometry,readAlpha} from "../engine/adaptiveGeometry";
import {autoBind, type BoneGuide, type MeshTarget} from "../engine/autoBinding";
import {transferWeights,smoothTopology} from "../engine/weightTransfer";
import {preserveLockedWeights} from "../engine/weightLocks";
import type {Mesh,MeshRig} from "../engine/types";
import type {RigProject} from "../engine/rigTypes";
import {compareMotion,type Comparison} from "../engine/compareMotion";
import {MeshPreview} from "./MeshPreview";
import {localizeAuditLabel, useI18n} from "../i18n";
import "./MeshWorkshop.css";

type Props={
  project: MeshRig|RigProject;
  targets: MeshTarget[]; guides:BoneGuide[]; taskDir:string;
  initialPart:string; initialBone:string;
  close:()=>void; apply:(id:string,mesh:Mesh,bone:string)=>void;
};
type Texture={image:HTMLImageElement; alpha:Uint8Array};

function loadTexture(taskDir:string,file:string) {
  const image=new Image();
  image.src="/files/"+encodeURIComponent(taskDir)+"/export/"+file.split("/").map(encodeURIComponent).join("/");
  return image.decode().then(()=>{
    return {image,alpha:readAlpha(image)};
  });
}

function original(target:MeshTarget):Mesh {
  if(target.mesh) return target.mesh;
  const [x,y,w,h]=target.bounds;
  return {vertices:[x,y,x+w,y,x+w,y+h,x,y+h],uvs:[0,0,1,0,1,1,0,1],
    triangles:[0,1,2,0,2,3],deform_mode:"lbs",bone_ids:[target.primary],
    skin_weights:[1,0,0,0,1,0,0,0,1,0,0,0,1,0,0,0],skin_indices:Array(16).fill(0)};
}

export function MeshWorkshop(props:Props) {
  const { t } = useI18n();
  const ref=useRef<HTMLDialogElement>(null);
  // Keep the inputs stable while the underlying studio updates its frame counter.
  const [{targets,guides}]=useState(()=>({targets:props.targets,guides:props.guides}));
  const [partId,setPart]=useState(props.initialPart);
  const target=targets.find(t=>t.id===partId) ?? targets[0];
  useEffect(()=>{
    const el=ref.current!;el.showModal();
    return ()=>el.close();
  },[]);
  return <dialog className="mesh-workshop" ref={ref} onCancel={e=>{e.preventDefault();props.close();}}
    aria-label={t("Mesh & Weights", "网格与权重")}>
    <header><h2>{t("Mesh & Weights", "网格与权重")}</h2>
      <select aria-label={t("Mesh part", "网格部件")} value={target?.id} onChange={e=>setPart(e.target.value)}>
        {targets.map(t=><option key={t.id} value={t.id}>{t.id}</option>)}
      </select>
      <button onClick={props.close}>{t("Cancel", "取消")}</button>
    </header>
    {target ? <PartEditor key={target.id} {...props} target={target} guides={guides}/> :
      <p>{t("Show and unlock a skinned part first. Face deform layers are edited separately.", "请先显示并解锁一个蒙皮部件。表情变形层单独处理。")}</p>}
  </dialog>;
}

function useMotionCheck(project:MeshRig|RigProject,id:string,source:Mesh,mesh?:Mesh) {
  const [job,start]=useState<Mesh>();
  const [progress,setProgress]=useState(0);
  const [result,finish]=useState<Comparison>();
  const [failure,fail]=useState("");
  const [locate,focus]=useState(false);
  const active=!!mesh && job===mesh;
  useEffect(()=>{
    if(!active || !mesh) return;
    const scan=compareMotion(project,id,source,mesh);
    let frame=requestAnimationFrame(tick);
    function tick() {
      const stop=performance.now()+7;
      try {
        do {
          const step=scan.next();
          if(step.done) {finish(step.value); return;}
          if(performance.now()>=stop) {setProgress(step.value);break;}
        } while(true);
        frame=requestAnimationFrame(tick);
      } catch(e){fail(e instanceof Error?e.message:String(e));}
    }
    return ()=>cancelAnimationFrame(frame);
  },[project,id,active,source,mesh]);
  function toggle() {
    finish(undefined);fail("");focus(false);setProgress(0);
    start(active?undefined:mesh);
  }
  return {active,progress,result:active?result:undefined,failure:active?failure:"",toggle,
    sample:active && locate?result?.worst:undefined,focus};
}

function PartEditor({project,target,guides,initialBone,taskDir,apply}:Props & {target:MeshTarget}) {
  const { locale, t, engineText } = useI18n();
  const localeRef = useRef(locale);
  localeRef.current = locale;
  const [texture,setTexture]=useState<Texture>();
  const [error,setError]=useState("");
  const [density,setDensity]=useState(1);
  const [adaptive,setAdaptive]=useState(true);
  const [mode,setMode]=useState(target.mesh?"transfer":"auto");
  const [ids,setIds]=useState(target.suggested);
  const [softness,setSoftness]=useState(1), [passes,setPasses]=useState(0);
  const [old,showOld]=useState(false);
  const [wire,setWire]=useState(true),[heat,setHeat]=useState(false),[bones,setBones]=useState(true);
  const [angle,setAngle]=useState(0), [zoom,setZoom]=useState(1);
  const [selected,select]=useState(target.suggested.includes(initialBone)?initialBone:target.primary);
  const source=useMemo(()=>original(target),[target]);
  useEffect(()=>{
    let cancelled=false;
    loadTexture(taskDir,target.file).then(t=>{if(!cancelled)setTexture(t);})
      .catch(()=>{if(!cancelled)setError(localeRef.current === "zh-CN" ? "贴图载入失败，请检查部件文件" : "Failed to load texture; check part file.");});
    return ()=>{cancelled=true;};
  },[taskDir,target.file]);
  const locks=source.locked_bones;
  const active=mode==="transfer"?source.bone_ids:ids;
  const binding=useMemo(()=>active.map(id=>guides.find(b=>b.id===id)!),[active,guides]);
  const candidate=useMemo(()=>{
    if(!texture)return {};
    try {
      if(!binding.length)throw Error("至少选择一根参与绑定的骨骼");
      const {alpha,image}=texture;
      const geometry=adaptive?adaptiveGeometry(alpha,image.naturalWidth,image.naturalHeight,target.bounds,
        binding.flatMap(b=>[b.head,b.tail]),density):source;
      // A new topology needs a reference on that very same surface for locked weights.
      const reference=mode==="transfer" || locks?.length ? transferWeights(source,geometry) : undefined;
      const proposal=mode==="auto"?autoBind(geometry,binding,softness):reference!;
      const mesh=mode==="auto" && locks?.length ? preserveLockedWeights(reference!,proposal,locks) : proposal;
      return {mesh,reference};
    } catch(e) {return {failure:e instanceof Error?e.message:String(e)};}
  },[texture,source,target,adaptive,density,binding,mode,softness,locks]);
  const mesh=useMemo(()=>{
    if(!candidate.mesh || !passes) return candidate.mesh;
    const smoothed=smoothTopology(candidate.mesh,.5,passes);
    return locks?.length ? preserveLockedWeights(candidate.reference!,smoothed,locks) : smoothed;
  },[candidate,passes,locks]);
  const boneId=active.includes(selected)?selected:active[0] ?? target.primary;
  const check=useMotionCheck(project,target.id,source,mesh);
  const {result,sample}=check;
  const risk=result && (result.candidate.flips>result.original.flips || result.candidate.compression>result.original.compression);
  const showing=old?source:mesh;
  const sorted=useMemo(()=>[...guides].sort((a,b)=>Number(target.suggested.includes(b.id))-Number(target.suggested.includes(a.id))),[guides,target]);
  const rawReason=error || candidate.failure;
  const reason=rawReason === "至少选择一根参与绑定的骨骼"
    ? t("Select at least one bone to bind", "至少选择一根参与绑定的骨骼")
    : rawReason ? engineText(rawReason) : "";
  return <div className="mw-grid">
    <section className="mw-view">
      <div className="mw-toolbar">
        <button aria-pressed={old} onClick={()=>showOld(true)}>{t("Original", "原始")}</button>
        <button aria-pressed={!old} onClick={()=>showOld(false)}>{t("Candidate", "新方案")}</button>
        <button aria-pressed={check.active} disabled={!mesh} onClick={check.toggle}
          title={"clips" in project
            ? t("Compare all clips and keyframes at project FPS", "按工程帧率检查所有动作和关键帧")
            : t("Compare this part frame-by-frame across all audit motions", "用变形检查的全部动作逐帧对照此部件")}>{t("Compare Motion", "动作对照")}</button>
        <div/>
        <button aria-pressed={wire} onClick={()=>setWire(!wire)}>{t("Wireframe", "网格")}</button>
        <button disabled={!!sample} aria-pressed={!sample && bones} onClick={()=>setBones(!bones)}>{t("Bones", "骨骼")}</button>
        <button aria-pressed={heat} onClick={()=>setHeat(!heat)}>{t("Heatmap", "权重热图")}</button>
      </div>
      {check.active && <div className="mw-check" aria-live="polite">
        {result ? <>
          <span data-worse={!!risk}>{t(
            `${result.frames} frames · raw  Flips ${result.original.flips} → ${result.candidate.flips}  Squashed ${result.original.compression} → ${result.candidate.compression}${risk ? "  Higher risk" : ""}`,
            `${result.frames} 帧 · 保护前　翻面 ${result.original.flips} → ${result.candidate.flips}　挤压 ${result.original.compression} → ${result.candidate.compression}${risk ? "　风险增加" : ""}`
          )}</span>
          <button aria-pressed={!!sample} onClick={()=>check.focus(!sample)}>{sample ? t("Back to Test Pose", "返回试转") : t("Jump to Min-Area Frame", "定位最小面积帧")}</button>
        </> : check.failure ? <span role="alert">{engineText(check.failure)}</span> : <span>{t(`Comparing original vs candidate  ${Math.round(100*check.progress)}%`, `正在对照原始和新方案　${Math.round(100*check.progress)}%`)}</span>}
      </div>}
      {texture && showing ? <MeshPreview mesh={showing} image={texture.image} guides={guides}
        selected={boneId} angle={angle} wire={wire} heat={heat} bones={!sample && bones} sample={sample?.points[old?0:1]} zoom={zoom}/> :
        <div className="mw-picture mw-empty">{reason || t("Reading alpha contour…", "正在读取透明轮廓…")}</div>}
      <div className="mw-controls">
        {sample ? <strong>{localizeAuditLabel(sample.label, locale)} · {sample.seconds.toFixed(2)}{t("s", " 秒")}</strong> : null}
        <label>{sample ? t("Inspect Bone", "查看骨权") : t("Test Bone", "试转骨骼")}<select aria-label={t("Test bone", "试转骨骼")} value={boneId} onChange={e=>select(e.target.value)}>
          {active.map(id=><option key={id}>{id}</option>)}</select></label>
        {!sample && <><label>{t("Rotate", "旋转")} {angle}°<input aria-label={t("Test angle", "试转角度")} type="range" min="-90" max="90" value={angle} onChange={e=>setAngle(+e.target.value)}/></label>
        <button onClick={()=>setAngle(0)}>{t("Zero", "归零")}</button></>}
        <label>{t("Zoom", "缩放")} {zoom.toFixed(1)}×<input aria-label={t("Preview zoom", "预览缩放")} type="range" min=".5" max="4" step=".1" value={zoom} onChange={e=>setZoom(+e.target.value)}/></label>
      </div>
      <small>{sample
        ? t("Toggle Original and Candidate to compare the same frame. ", "切换原始和新方案可对比同一帧。")
        : t("Drag to pan, double-click to center. Test rotation does not save keyframes. ", "拖动平移，双击居中。试转不写入关键帧。")}
        {t("Red marks pre-protection flips; yellow marks compression.", "红色提示保护前翻面，黄色提示挤压。")}</small>
    </section>
    <section className="mw-options">
      <div className="mw-scroll" onChange={()=>showOld(false)}>
        <h3>{t("Mesh Generation", "网格生成")}</h3>
        <label>{t("Mesh Type", "网格类型")}<select value={adaptive?"adaptive":"current"} onChange={e=>setAdaptive(e.target.value==="adaptive")}>
          <option value="adaptive">{t("Alpha Contour · Joint Refine", "透明轮廓 · 关节加密")}</option>
          {target.mesh && <option value="current">{t("Keep Current Mesh", "沿用当前网格")}</option>}
        </select></label>
        {adaptive && <label>{t("Mesh Density", "网格密度")} <span className="mw-value">{density.toFixed(1)}×</span>
          <input aria-label={t("Mesh density", "网格密度")} type="range" min=".6" max="2" step=".1" value={density} onChange={e=>setDensity(+e.target.value)}/></label>}
        <h3>{t("Skin Weights", "蒙皮权重")}</h3>
        <label>{t("Weight Source", "权重来源")}<select aria-label={t("Weight source", "权重来源")} value={mode} onChange={e=>setMode(e.target.value)}>
          <option value="transfer">{target.mesh ? t("Transfer Existing Weights", "迁移原权重") : t("Keep Single-Bone Bind", "保留单骨绑定")}</option>
          <option value="auto">{t("Auto-Bind Along Mesh", "沿网格自动绑定")}</option>
        </select></label>
        {!!locks?.length && <small className="mw-locked">{t(
          `Locked: ${locks.join(", ")}. Unlock in weight painting mode.`,
          `已锁定 ${locks.join("、")}。可到权重画笔解锁。`
        )}</small>}
        {mode==="auto" ? <>
          <label>{t("Blend Softness", "过渡宽度")} <span className="mw-value">{softness.toFixed(1)}×</span>
            <input aria-label={t("Blend softness", "过渡宽度")} type="range" min=".3" max="2" step=".1" value={softness} onChange={e=>setSoftness(+e.target.value)}/></label>
          <details open><summary>{t(`Bound Bones · ${ids.length}`, `参与绑定的骨骼 · ${ids.length}`)}</summary>
            <div className="mw-bind">{sorted.map(b=><label key={b.id}>
              <input type="checkbox" disabled={locks?.includes(b.id)} checked={ids.includes(b.id)} onChange={e=>{
                setIds(e.target.checked?[...ids,b.id]:ids.filter(id=>id!==b.id));
                if(e.target.checked) select(b.id);
              }}/>{b.id}</label>)}</div>
          </details>
          <small>{t("Propagates weights along mesh edges and recomputes unlocked bones. Up to 4 bones per vertex.", "按网格边传播权重，重算未锁定的权重。每点最多受四根骨骼影响。")}</small>
        </> : <small>{target.mesh
          ? t("Interpolates inside original triangles and clamps outside bounds. Test rotate before applying.", "在原三角面内插值。原范围外取最近边界，试转后再应用。")
          : t("All vertices follow the part's primary bone.", "所有顶点跟随部件主骨骼。")}</small>}
        <label>{t("Mesh Smooth", "沿网格平滑")} <span className="mw-value">{passes ? t(`${passes} pass${passes > 1 ? "es" : ""}`, `${passes} 次`) : t("Off", "关闭")}</span>
          <input aria-label={t("Mesh smoothing passes", "沿网格平滑")} type="range" min="0" max="6" value={passes} onChange={e=>setPasses(+e.target.value)}/></label>
        <small>{t("Smoothing preserves single-bone 100% vertices and never crosses disconnected islands.", "平滑保留单骨全权点，不跨越断开的网格。")}</small>
      </div>
      <div className="mw-apply">
        {reason ? <small role="alert">{reason}</small> :
          <small>{target.mesh ? t(`${source.vertices.length/2} verts`, `${source.vertices.length/2} 顶点`) : t("Single-bone sprite", "单骨贴图")} → {mesh ? t(`${mesh.vertices.length/2} verts`, `${mesh.vertices.length/2} 顶点`) : t("Computing…", "计算中")}</small>}
        <button className="primary" disabled={!mesh || old} onClick={()=>mesh && apply(target.id,mesh,boneId)}>{t("Apply to Part", "应用到部件")}</button>
        <small>{t("Replaces only this part. Undoable; save to write to disk.", "只替换当前部件。可撤销，保存后写入。")}</small>
      </div>
    </section>
  </div>;
}
