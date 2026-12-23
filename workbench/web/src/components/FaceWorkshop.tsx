import {useEffect,useLayoutEffect,useMemo,useRef,useState,type PointerEvent} from "react";
import type {MeshRig,Pose,Vec2} from "../engine/types";
import {faceControls,visemes,type FaceAdjustment} from "../engine/faceSettings";
import {defaults,faceRig,regionBox,type Driver,type FaceRig} from "../engine/faceDeformers";
import {headDefaults,headTurn,type HeadTurn} from "../engine/headTurn";
import {resolveActiveParts} from "../engine/skinning";
import {PhysicsRuntime} from "../engine/physics";
import {PortraitRenderer} from "../engine/webglRenderer";
import {FaceWarpLayers} from "./FaceWarpLayers";
import {useI18n} from "../i18n";
import "./FaceWorkshop.css";

type Props={rig:MeshRig;taskDir:string;close:()=>void;
  apply:(settings:FaceRig,yaw:number,pitch:number,detail:boolean|undefined,underlay:boolean|undefined,
    controls?:FaceAdjustment,head?:HeadTurn)=>void};
const rest:Required<FaceAdjustment>={turn:[0,0],gaze:[0,0],eyeL:1,eyeR:1,mouthSmile:0,mouthOpen:0,mouthRound:0,browY:0,browAngle:0};
const directionSpecs: [string, string, Vec2][] = [
  ["Left", "左转", [-1, 0]],
  ["Right", "右转", [1, 0]],
  ["Center", "回中", [0, 0]],
  ["Up", "抬头", [0, -1]],
  ["Down", "低头", [0, 1]],
];
const exampleSpecs: [string, string, FaceAdjustment][] = [
  ["Neutral", "中立", {}],
  ["Side Glance", "侧望", {turn:[1,-.18],gaze:[.68,0],mouthSmile:.35}],
  ["Half-Closed", "半闭眼", {eyeL:.47,eyeR:.47,mouthSmile:.4}],
  ["Left Wink", "眨左眼", {eyeL:0,eyeR:1,mouthSmile:.82,browY:.26}],
  ["Smile", "微笑", {mouthSmile:1,eyeL:.82,eyeR:.82,browY:.3}],
  ["Surprised", "惊讶", {eyeL:1.15,eyeR:1.15,browY:1,mouthOpen:.75,mouthRound:.74}],
];
const cue:Record<Driver,FaceAdjustment>={constant:{},left:{turn:[-1,0]},right:{turn:[1,0]},up:{turn:[0,-1]},
  down:{turn:[0,1]},blinkL:{eyeL:0},blinkR:{eyeR:0},open:{mouthOpen:1},smile:{mouthSmile:1},round:{mouthRound:1,mouthOpen:.6}};
const rad=Math.PI/180;
function toPose(p:Required<FaceAdjustment>,yaw:number,pitch:number):Pose {
  return {bones:{},yaw:p.turn[0]*yaw*rad,pitch:p.turn[1]*pitch*rad,roll:0,gazeX:p.gaze[0],gazeY:p.gaze[1],
    eyeOpen:1,eyeOpenL:p.eyeL,eyeOpenR:p.eyeR,mouthSmile:p.mouthSmile,mouthRound:p.mouthRound,
    mouthOpen:p.mouthOpen,browY:p.browY,browAngle:p.browAngle};
}
function exampleAt(t:number):Required<FaceAdjustment> {
  const phase=t*Math.PI/3;
  const blink=Math.min(1,Math.abs(t%3-1.05)/.17);
  return {...rest,turn:[Math.sin(phase),Math.sin(2*phase)*.68],
    gaze:[Math.sin(phase+.52)*.78,.25*Math.sin(2*phase+.4)],
    eyeL:blink,eyeR:t%6<3?blink:1,browY:.3*Math.sin(phase),
    mouthSmile:.45+.32*Math.cos(phase),mouthRound:.6*Math.sin(phase*3),
    mouthOpen:Math.max(0,.25+.32*Math.cos(8*t)+.14*Math.sin(13*t))};
}
function Range({label,v,min=0,max=1,on,step=.01,deg=false}:{
  label:string;v:number;min?:number;max?:number;on:(v:number)=>void;step?:number;deg?:boolean}) {
  return <label className="fw-range">{label}<input type="range" aria-label={label} min={min} max={max} step={step}
    value={v} onChange={e=>on(e.target.valueAsNumber)}/><span>{deg?Math.round(v)+"°":v.toFixed(2)}</span></label>;
}

function TurnPad({turn:[x,y],angles,change}:{turn:Vec2;angles:string;change:(point:Vec2)=>void}) {
  const { t } = useI18n();
  const clamp=(v:number)=>Math.round(Math.min(1,Math.max(-1,v))*100)/100;
  function drag(e:PointerEvent<HTMLButtonElement>) {
    const box=e.currentTarget.getBoundingClientRect();
    change([clamp(2*(e.clientX-box.left)/box.width-1),clamp(2*(e.clientY-box.top)/box.height-1)]);
  }
  return <>
    <button type="button" className="fw-turn-pad" aria-label={t("Head turn direction", "转头方向")}
      aria-description={t(`${angles}. Drag or use arrow keys to adjust, hold Shift for larger steps, Home to center.`,
        `${angles}。拖动或按方向键调整，按住 Shift 可加快，Home 回中。`)}
      title={t("Drag or use arrow keys, hold Shift for larger steps, Home to center", "拖动或按方向键调整，按住 Shift 可加快，Home 回中")}
      onPointerDown={e=>{
        if(!e.isPrimary || e.button!==0)return;
        e.preventDefault();
        e.currentTarget.focus({preventScroll:true});
        e.currentTarget.setPointerCapture(e.pointerId);
        drag(e);
      }}
      onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))drag(e);}}
      onKeyDown={e=>{
        const step=e.shiftKey ? .2 : .05;
        switch(e.key) {
          case "ArrowLeft":change([clamp(x-step),y]);break;
          case "ArrowRight":change([clamp(x+step),y]);break;
          case "ArrowUp":change([x,clamp(y-step)]);break;
          case "ArrowDown":change([x,clamp(y+step)]);break;
          case "Home":change([0,0]);break;
          default:return;
        }
        e.preventDefault();
      }}
      onClick={e=>{if(e.detail===0)change([0,0]);}}>
      <span aria-hidden="true" style={{left:(x+1)*50+"%",top:(y+1)*50+"%"}}/>
    </button>
    <div className="fw-turn-presets" role="group" aria-label={t("Head turn presets", "转头预设")}>
      {directionSpecs.map(([en,zh,point])=>
        <button type="button" key={en} aria-pressed={point[0]===x && point[1]===y}
          onClick={()=>change(point)}>{t(en, zh)}</button>)}
    </div>
  </>;
}

export function FaceWorkshop({rig,taskDir,close,apply}:Props) {
  const { locale, t, sample } = useI18n();
  const localeRef = useRef(locale);
  localeRef.current = locale;
  const dialog=useRef<HTMLDialogElement>(null),canvas=useRef<HTMLCanvasElement>(null),overlay=useRef<HTMLCanvasElement>(null);
  const host=useRef<HTMLDivElement>(null),renderer=useRef<PortraitRenderer|null>(null);
  const [model]=useState<MeshRig>(()=>({...rig,parts:resolveActiveParts(rig),slot_groups:[],character_overrides:{...rig.character_overrides},motion_params:{...rig.motion_params}}));
  const box=useMemo(()=>regionBox(model,"face"),[model]);
  const [settings,setSettings]=useState<FaceRig>(()=>({...faceRig(rig),enabled:true}));
  const [originalHead]=useState(()=>headTurn(rig));
  const [headDraft,setHeadDraft]=useState<HeadTurn>();
  const head=headDraft??originalHead;
  const [yaw,setYaw]=useState(rig.motion_params.head_yaw_max),[pitch,setPitch]=useState(rig.motion_params.head_pitch_max);
  const [springs,setSprings]=useState<Pose["bones"]>({});
  const [pose,setPose]=useState(()=>({...rest,...faceControls(rig)}));
  const [wire,toggleWire]=useState(false),[legacy,showLegacy]=useState(false),[hold,setHold]=useState(false);
  const [demo,play]=useState(false),[tab,select]=useState(0),[zoom,setZoom]=useState(1);
  const [pan,move]=useState<Vec2>([0,0]),drag=useRef<Vec2|null>(null);
  const [ready,loaded]=useState(false),[error,fail]=useState("");
  const [size,resize]=useState<Vec2>([1,1]);
  const [detail,toggleDetail]=useState(rig.character_overrides.hd_textures!==false);
  const [underlay,setUnderlay]=useState(rig.character_overrides.occlusion_underlays!==false);
  const [patches,countPatches]=useState({loaded:0,total:0});
  const [density,measure]=useState({loaded:0,total:0,maxScale:0});
  const [stats,report]=useState({vertices:0,flips:0});
  const frame=useMemo(()=>toPose(pose,yaw,pitch),[pose,yaw,pitch]);
  const angles=t(
    `Yaw ${(pose.turn[0]*yaw).toFixed(1)}°  Pitch ${(pose.turn[1]*pitch).toFixed(1)}°`,
    `水平 ${(pose.turn[0]*yaw).toFixed(1)}°　俯仰 ${(pose.turn[1]*pitch).toFixed(1)}°`
  );
  const knobs = {
    volume: t("Face Volume", "面部体积"),
    anchor: t("Jaw Anchor", "下颌固定"),
    cheek: t("Cheek Lift", "笑肌上提"),
    jaw: t("Jaw Follow", "下颌跟随"),
    lids: t("Eyelid Curve", "闭眼弧度"),
    gaze: t("Pupil Range", "瞳孔行程"),
    brow: t("Brow Arch", "眉弓起伏"),
    lips: t("Lips & Rounding", "嘴角与圆唇"),
  };
  const headKnobs = {
    contour: t("Face Contour", "脸部轮廓"),
    ears: t("Ear Depth", "耳部纵深"),
    fringe: t("Bangs Follow", "刘海跟随"),
    side: t("Side Hair Follow", "侧发跟随"),
    back: t("Back Hair Follow", "后发跟随"),
    tilt: t("Eye Axis Follow", "眼轴跟随"),
  };
  useLayoutEffect(()=>{
    const el=dialog.current!;el.showModal();
    const ro=new ResizeObserver(()=>resize([host.current!.clientWidth,host.current!.clientHeight]));
    ro.observe(host.current!);
    let closed=false,view:PortraitRenderer|undefined;
    try {
      view=renderer.current=new PortraitRenderer(canvas.current!,overlay.current!,()=>{
        if(!closed)fail(localeRef.current === "zh-CN" ? "部分贴图载入失败，请检查角色拆件。" : "Some textures failed to load; check character parts.");
      });
      view.loadRig(model,taskDir).then(()=>{if(!closed){measure(view!.detailStats());countPatches(view!.underlayStats());loaded(true);}}).catch(e=>{if(!closed)fail(String(e));});
    } catch(e){fail(String(e));}
    return ()=>{closed=true;ro.disconnect();view?.dispose();renderer.current=null;el.close();};
  },[model,taskDir]);
  useLayoutEffect(()=>{
    if(ready)renderer.current?.resize(...size);
  },[ready,size]);
  useLayoutEffect(()=>{
    const view=renderer.current;
    if(!ready || !view || !box || !size[0] || !size[1])return;
    const [x,y,w,h]=box;
    const z=.79*zoom*Math.min(size[0]/w,size[1]/h);
    model.motion_params.head_yaw_max=yaw;model.motion_params.head_pitch_max=pitch;
    model.character_overrides.hd_textures=detail;
    model.character_overrides.occlusion_underlays=underlay;
    model.character_overrides.face_deformers=legacy?{enabled:false}:settings;
    model.character_overrides.head_turn=legacy?{...head,enabled:false}:head;
    view.camera={zoom:z,panX:size[0]/2+pan[0]-z*(x+w/2),panY:size[1]/2+pan[1]-z*(y+h*.54)};
    view.render({...frame,bones:springs},{wireframe:wire,faceWire:true,headWire:tab===1});
    const s=view.faceStats(tab===1);
    report(old=>old.vertices===s.vertices && old.flips===s.flips?old:s);
  },[model,settings,head,frame,box,ready,size,pan,zoom,legacy,wire,yaw,pitch,detail,underlay,tab,springs]);
  useEffect(()=>{
    if(!demo)return;
    const physics=new PhysicsRuntime(model,()=>.5);
    let id=0,last=performance.now(),time=0;
    function tick(now:number) {
      if(now-last>=1000/36) {
        const dt=Math.min(.25,(now-last)/1000);
        const m=model.motion_params;
        const samplePose=physics.update(dt,{headPreview:t=>toPose(exampleAt(t),m.head_yaw_max,m.head_pitch_max)});
        time+=dt;
        setSprings(samplePose.bones);
        setPose(exampleAt(time));
        last=now;
      }
      id=requestAnimationFrame(tick);
    }
    id=requestAnimationFrame(tick);return ()=>cancelAnimationFrame(id);
  },[demo,model]);
  function change(next:FaceAdjustment,reset=false) {
    play(false);
    setSprings({});
    setPose({...(reset?rest:pose),...next});
  }
  function update(patch:Partial<FaceRig>) {
    showLegacy(false);
    setSettings({...settings,...patch});
  }
  function updateHead(patch:Partial<HeadTurn>) {
    showLegacy(false);
    setHeadDraft({...head,enabled:true,...patch});
  }
  function axis(key:"turn"|"gaze",i:number,value:number) {
    const p:Vec2=[...pose[key]];
    p[i]=value;change({[key]:p});
  }
  const features=[
    ["eyeL", t("Left Eye Open", "左眼开度"), 0, 1.2],
    ["eyeR", t("Right Eye Open", "右眼开度"), 0, 1.2],
    ["browY", t("Brow Height", "眉毛高度"), -1, 1],
    ["browAngle", t("Brow Angle", "眉毛角度"), -1, 1],
    ["mouthOpen", t("Mouth Open", "嘴部开合"), 0, 1],
    ["mouthSmile", t("Smile Curve", "嘴角弧度"), -1, 1],
    ["mouthRound", t("Lip Round", "圆唇程度"), -1, 1],
  ] as const;
  function poseSliders(start:number,end:number) {
    return features.slice(start,end).map(([key,label,min,max])=><Range key={key} label={label}
      min={min} max={max} v={pose[key]} on={value=>change({[key]:value})}/>);
  }
  const limits=<>
    <Range label={t("Yaw Limit", "水平上限")} v={yaw} max={65} step={1} deg on={setYaw}/>
    <Range label={t("Pitch Limit", "俯仰上限")} v={pitch} max={50} step={1} deg on={setPitch}/>
  </>;
  const tabLabels = [t("Expressions", "试表情"), t("Head Turn", "头部联动"), t("Deform Params", "变形参数"), t("Custom Layers", "自定义层")];
  return <dialog className="face-workshop" aria-label={t("Face Deformation", "面部变形")} ref={dialog}
    onCancel={e=>{e.preventDefault();close();}}>
    <header><h2>{t("Face Deformation", "面部变形")}</h2><span>{sample(rig.label)}</span><button onClick={close}>{t("Cancel", "取消")}</button></header>
    <div className="fw-main">
      <section className="fw-view">
        <div className="fw-bar">
          <button aria-pressed={legacy} onClick={()=>showLegacy(true)}>{t("Legacy", "旧版")}</button>
          <button aria-pressed={!legacy} onClick={()=>showLegacy(false)}>{t("Layered Deform", "分层变形")}</button>
          <div/>
          <button aria-pressed={detail && density.loaded>0} disabled={!density.loaded}
            title={density.loaded
              ? t("Switch between standard and HD textures at the same pose and framing", "保持姿势和取景，切换普通贴图和高清贴图")
              : t("No HD textures loaded. Bind native high-res crops per the workflow guide.", "尚未载入高清贴图。按手册为部件绑定原生高精裁图。")}
            onClick={()=>toggleDetail(!detail)}>{t("HD Textures", "高清贴图")}</button>
          <button aria-pressed={underlay && patches.loaded>0} disabled={!patches.loaded}
            title={patches.loaded
              ? t("Render occlusion underlays behind the character using the parent part's bones and weights", "跟随原部件的骨骼与权重，在角色底层绘制遮挡区")
              : t("No occlusion underlays loaded. Bind underlay textures per the workflow guide.", "尚未载入补底。按手册为后发或衣物绑定遮挡区贴图。")}
            onClick={()=>setUnderlay(!underlay)}>{t("Underlays", "遮挡补底")}</button>
          <button aria-pressed={wire} onClick={()=>toggleWire(!wire)}>{tab===1 ? t("Head Mesh", "头部网格") : t("Face Mesh", "面部网格")}</button>
          <button aria-pressed={demo} onClick={()=>play(!demo)}>{demo ? t("Pause Demo", "暂停演示") : t("Auto Demo", "自动演示")}</button>
        </div>
        <div className="fw-canvas" ref={host} onPointerDown={e=>{
          drag.current=[e.clientX-pan[0],e.clientY-pan[1]];e.currentTarget.setPointerCapture(e.pointerId);
        }} onPointerMove={e=>{if(drag.current)move([e.clientX-drag.current[0],e.clientY-drag.current[1]]);}}
          onLostPointerCapture={()=>drag.current=null} onDoubleClick={()=>{move([0,0]);setZoom(1);}}>
          <canvas ref={canvas} aria-label={t("Face preview", "面部预览")}/><canvas ref={overlay} aria-hidden="true"/>
          {error || !ready || !box ? <div role="alert">{error || (!box ? t("No face parts found", "未找到面部拆件") : t("Loading face layers…", "加载面部图层…"))}</div> :
            <small data-risk={stats.flips>0}>{stats.vertices} {t("verts", "顶点")}  {t("Flips", "翻面")} {stats.flips}
              {density.total>0 && (detail && density.loaded
                ? t(`  HD ${density.loaded}/${density.total} · max ${+density.maxScale.toFixed(2)}×`, `　高清 ${density.loaded}/${density.total} · 最高 ${+density.maxScale.toFixed(2)}×`)
                : t("  Base 1×", "　原尺寸 1×"))}
              {density.total>density.loaded && t(`  ${density.total-density.loaded} fallback`, `　${density.total-density.loaded} 张回退`)}
              {patches.total>patches.loaded && t("  Missing underlay", "　补底缺失")}</small>}
        </div>
        <div className="fw-bar fw-presets">
          {exampleSpecs.map(([en,zh,example])=><button key={en} onClick={()=>change(example,true)}>{t(en, zh)}</button>)}
        </div>
        <div className="fw-bottom"><small>{t("Drag to pan, double-click to reset", "拖动平移，双击复位")}</small>
          <Range label={t("Zoom", "放大")} v={zoom} min={.7} max={3} step={.05} on={setZoom}/></div>
      </section>
      <section className="fw-side">
        <div className="fw-tabs">{tabLabels.map((label,i)=>
          <button key={i} aria-pressed={tab===i} onClick={()=>select(i)}>{label}{i===3 && settings.layers.length?" · "+settings.layers.length:""}</button>)}</div>
        <div className="fw-scroll" key={tab}>
          {tab===0 && <>
            <h3>{t("Head & Gaze", "头部与视线")}</h3>
            <Range label={t("Head Yaw", "左右转头")} min={-1} v={pose.turn[0]} on={v=>axis("turn",0,v)}/>
            <Range label={t("Head Pitch", "抬头低头")} min={-1} v={pose.turn[1]} on={v=>axis("turn",1,v)}/>
            <Range label={t("Gaze X", "视线水平")} min={-1} v={pose.gaze[0]} on={v=>axis("gaze",0,v)}/>
            <Range label={t("Gaze Y", "视线垂直")} min={-1} v={pose.gaze[1]} on={v=>axis("gaze",1,v)}/>
            <h3>{t("Eyes & Brows", "眉眼")}</h3>{poseSliders(0,4)}
            <h3>{t("Mouth Shapes", "口型")}</h3>
            <div className="fw-vowels">{Object.entries(visemes).map(([name,value])=>
              <button key={name} onClick={()=>change(value)}>{name}</button>)}</div>
            {poseSliders(4,7)}
          </>}
          {tab===1 && <div className="fw-turn">
            <div className="fw-turn-row">
              <button type="button" aria-label={t("Full Head Turn", "整体转头")} aria-pressed={!legacy && head.enabled}
                title={t("Toggle linked contour, ear, and hair follow while keeping the current angle", "保持朝向，切换脸部轮廓、耳朵和头发联动")}
                onClick={()=>updateHead({enabled:legacy || !head.enabled})}>
                {t("Full Head Turn", "整体转头")} <b aria-hidden="true">{!legacy && head.enabled ? t("On", "开") : t("Off", "关")}</b>
              </button>
              <output aria-label={t("Current angles", "当前角度")} aria-live="off">{angles}</output>
            </div>
            <TurnPad turn={pose.turn} angles={angles} change={turn=>change({turn})}/>
            <small>{t("Drag the dot or press arrow keys to turn; Home to center.", "拖动圆点或按方向键转头，Home 回中。")}</small>
            {limits}
            <div className="fw-turn-row fw-turn-strength">
              <h3>{t("Follow Strength", "联动强度")}</h3>
              <button type="button" onClick={()=>updateHead({...headDefaults,enabled:true})}>{t("Reset", "重置强度")}</button>
            </div>
            {(Object.keys(headKnobs) as (keyof typeof headKnobs)[]).map(key=>
              <Range key={key} label={headKnobs[key]} max={key==="tilt"?1:1.5}
                v={head[key]} on={value=>updateHead({[key]:value})}/>)}
          </div>}
          {tab===2 && <>
            <h3>{t("Turn Range", "转头范围")}</h3>
            {limits}
            <h3>{t("Surface & Jaw", "曲面与下颌")}</h3>
            {(Object.keys(knobs) as (keyof typeof knobs)[]).map(key=><Range key={key} label={knobs[key]} max={key==="anchor"?1:1.5}
              v={settings[key]} on={v=>update({[key]:v})}/>)}
            <button onClick={()=>{update(defaults);setYaw(rig.motion_params.head_yaw_max);setPitch(rig.motion_params.head_pitch_max);}}>{t("Reset Deform Params", "重置变形参数")}</button>
            <p>{t("Tune eyes, brows, and mouth first, then custom warp layers, then face surface and head turn. Check hairline and cheek occlusion at wide angles.",
              "先调眉眼和嘴，再叠加自定义层，最后联动脸部曲面和头骨。大角度时请检查发际线与脸侧遮挡。")}</p>
          </>}
          {tab===3 && <FaceWarpLayers rig={model} settings={settings} pose={frame}
            change={layers=>update({layers})} preview={driver=>{showLegacy(false);change(cue[driver],true);}}/>}
        </div>
        <footer>
          <label><input type="checkbox" checked={hold} onChange={e=>setHold(e.target.checked)}/> {t("Also pin current expression & head angle", "同时固定当前表情与朝向")}</label>
          <button className="primary" disabled={!box || !ready || !!error}
            onClick={()=>apply({...settings,enabled:!legacy},yaw,pitch,density.total?detail:undefined,patches.total?underlay:undefined,
              hold?pose:undefined,headDraft)}>{legacy ? t("Revert to Legacy Deform", "切回旧版变形") : t("Apply to Character", "应用到角色")}</button>
          <small>{hold ? t("Pinned pose can be reset to Auto in Face Controls. ", "固定后可在面部控制恢复自动。") : t("Preview expressions are not saved unless pinned. ", "试表情不写入动作。")}
            {t("Undoable; save tuning to write to disk.", "可撤销，保存调校后写入。")}</small>
        </footer>
      </section>
    </div>
  </dialog>;
}
