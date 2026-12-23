import { useState } from "react";
import type { Bone, Expression, MeshRig, MotionParams, PhysicsChain, RigPart } from "../engine/types";
import { activeOption, resolveActiveParts, recomputeWeightsForPart, type PaintMode } from "../engine/skinning";
import type { Edit } from "./OutlineSidebar";
import { expressionOffsets } from "../engine/faceSettings";
import type { PerformanceId } from "../engine/performances";
import { PerformanceSequence } from "./PerformanceSequence";
import { FaceControls } from "./FaceControls";
import { useI18n } from "../i18n";

export interface Brush { mode: PaintMode; radius: number; strength: number }
type NumericKeys<T> = { [K in keyof T]-?: NonNullable<T[K]> extends number ? K : never }[keyof T];
type RangeSpec<T> = [NumericKeys<T>, string, string, number, number, number];
const motionRanges: RangeSpec<MotionParams>[] = [
  ["waist_wave_amp","Waist S-Wave Amp","腰部 S 波振幅",0,3,.05],
  ["waist_wave_speed","Waist S-Wave Speed","腰部 S 波速度",0,4,.05],
  ["waist_counter_ratio","Upper/Lower Counter Ratio","上下身反向比",0,1.5,.05],
  ["bust_bounce","Bust Bounce","胸部弹性",0,2,.01],
  ["hair_sway","Hair Sway","发丝摆幅",0,3,.05],
  ["cloth_sway","Cloth Sway","衣物摆幅",0,3,.05],
  ["head_yaw_max","Head Yaw Max (°)","左右转头上限（°）",0,65,1],
  ["head_pitch_max","Head Pitch Max (°)","俯仰上限（°）",0,50,1],
  ["head_roll_max","Head Roll Max (°)","侧倾上限（°）",0,45,1],
  ["face_3d_depth","Face 3D Depth","面部纵深",0,3,.05]
];
const chainNamesEn: Record<string,string> = {
  back_hair_L:"Back Hair (L)", back_hair_R:"Back Hair (R)", hair_side_L:"Side Hair (L)",
  hair_side_R:"Side Hair (R)", hair_bangs:"Front Bangs", apron_front:"Front Apron",
  earring_L:"Earring (L)", earring_R:"Earring (R)", whale_tail:"Whale Tail"
};
const chainNamesZh: Record<string,string> = {
  back_hair_L:"后发·左链", back_hair_R:"后发·右链", hair_side_L:"左鬓发",
  hair_side_R:"右鬓发", hair_bangs:"前刘海", apron_front:"前围裙",
  earring_L:"左耳饰", earring_R:"右耳饰", whale_tail:"鲸尾"
};
const chainRanges: RangeSpec<PhysicsChain>[] = [
  ["stiffness","Stiffness","刚度",1,150,.5],
  ["damping","Damping","阻尼",0,25,.1],
  ["reaction","Reaction","反应强度",0,5,.05],
  ["max_angle_deg","Max Swing Angle (°)","摆角上限（°）",0,90,.5],
  ["gravity_bias","Gravity Bias","重力偏置",-3,3,.05],
  ["wind_scale","Wind Scale","风力倍率",0,5,.05]
];
function Range({ label, value, min, max, step, change }: { label:string; value:number; min:number; max:number; step:number; change:(n:number)=>void }) {
  return <label className="range"><span>{label}</span><output>{value.toFixed(step >= 1 ? 0 : 2)}</output>
    <input type="range" value={value} min={min} max={max} step={step} onChange={e => change(e.target.valueAsNumber)}/></label>;
}
function Check({label,value,change}:{label:string;value:boolean;change:()=>void}) {
  return <label className="check"><input type="checkbox" checked={value} onChange={change}/>{label}</label>;
}
type Props = {selectSlot:(group:string, option:string)=>void; rig:MeshRig; bone?:Bone; part?:RigPart; edit:Edit; demo:boolean; setDemo:(b:boolean)=>void;
  auto:boolean; setAuto:(b:boolean)=>void; brush:Brush; setBrush:(b:Brush)=>void; rebuild:()=>void; busy:boolean;
  playSequence:(ids:PerformanceId[])=>void; begin:()=>void; end:()=>void};
export function TuningPanel({selectSlot,rig,bone,part,edit,demo,setDemo,auto,setAuto,brush,setBrush,rebuild,busy,begin,end,playSequence}:Props) {
  const { locale, t, sample } = useI18n();
  const [tab,setTab] = useState(0), [chainId,setChain] = useState("");
  const chain = rig.physics_chains.find(c => c.id === chainId) ?? rig.physics_chains[0];
  const motion = rig.motion_params;
  const expressions = {
    calm: t("Calm", "平静"),
    happy: t("Happy", "开心"),
    surprised: t("Surprised", "惊讶"),
    serious: t("Serious", "严肃"),
  } as const;
  const offsets: Record<keyof Expression, string> = {
    brow_y: t("Brow Height", "眉高"),
    brow_angle: t("Brow Angle", "眉角"),
    mouth_smile: t("Smile", "微笑"),
    mouth_open_bias: t("Mouth Open", "张嘴"),
    eye_open_bias: t("Eye Open", "睁眼"),
  };
  const chainNames = locale === "zh-CN" ? chainNamesZh : chainNamesEn;
  function ranges<T extends object>(obj:T, specs:RangeSpec<T>[]) {
    return specs.map(([k,en,zh,min,max,step]) => <Range key={String(k)} label={t(en, zh)} min={min} max={max} step={step}
      value={Number(obj[k] ?? 1)} change={v => edit(() => Object.assign(obj,{[k]:v}))}/>);
  }
  function weights() {
    for (const p of resolveActiveParts(rig)) if (bone && !p.locked && p.mesh.deform_mode === "lbs" && p.mesh.bone_ids.includes(bone.id))
      recomputeWeightsForPart(p,rig.bones);
  }
  const tabLabels = [t("Motion & Face", "动作与表情"), t("Hair & Physics", "发丝与物理"), t("Bones & Weights", "骨骼与权重")];
  return <aside className="tuning"><h2>{t("Tuning", "调校面板")}</h2><div className="tabs">{tabLabels.map((label,i) =>
    <button key={i} aria-pressed={i===tab} onClick={() => setTab(i)}>{label}</button>)}</div>
    <div className="tune-scroll" onPointerDown={e => { if (e.target instanceof HTMLInputElement && e.target.type === "range") begin(); }}
      onPointerUp={end} onPointerCancel={end} onBlur={end}>
    {tab === 0 && <>
      <PerformanceSequence rig={rig} edit={edit} disabled={busy} onPlay={playSequence}/>
      <FaceControls rig={rig} edit={edit} begin={begin} end={end}/>
      <h3>{t("Expression Presets", "表情预设")}</h3><div className="tools">{(Object.keys(expressions) as (keyof typeof expressions)[]).map(k =>
        <button key={k} aria-pressed={motion.active_expression === k} onClick={() => edit(() => { motion.active_expression=k; })}>{expressions[k]}</button>)}</div>
      {!!rig.slot_groups?.length && <section className="appearance-slots"><h3>{t("Outfits & Slots", "造型与换装")}</h3>
      {rig.slot_groups.map(group => <fieldset key={group.id}><legend>{sample(group.label)}</legend><div>
        {group.options.map(option => <button key={option.id} aria-pressed={activeOption(rig, group)?.id === option.id}
          onClick={() => selectSlot(group.id, option.id)}>{sample(option.label)}</button>)}
      </div></fieldset>)}</section>}<h3>{t("Motion Drivers", "动作驱动")}</h3><div className="checks">
      {([
        ["mouse_follow", t("Mouse Follow", "鼠标跟随")],
        ["auto_breath", t("Auto Breath", "自动呼吸")],
        ["auto_blink", t("Auto Blink", "自动眨眼")],
        ["speaking", t("Lip Sync", "说话口型")],
        ["waist_wave_enabled", t("Waist S-Wave", "腰部 S 波")]
      ] as const).map(([k,label]) =>
        <Check key={k} label={label} value={motion[k]} change={() => edit(() => { motion[k] = !motion[k]; })}/>)}
      </div><Check label={t("Auto Full-Range Demo", "自动大动态演示")} value={demo} change={() => setDemo(!demo)}/>
      {ranges(motion,motionRanges)}
      <h3>{t("Expression Offsets", "表情叠加偏移")}</h3>{(Object.keys(offsets) as (keyof Expression)[]).map(k => <Range key={k} label={offsets[k]} min={-1} max={1} step={.01}
        value={expressionOffsets(rig)?.[k] ?? 0} change={v => edit(() => { rig.character_overrides.expression_offsets={...expressionOffsets(rig),[k]:v}; })}/>)}</>}
    {tab === 1 && <><h3>{t("Global Wind", "全局风场")}</h3>{ranges(motion,[["wind_strength","Wind Strength","风力",0,4,.01],["wind_angle_deg","Wind Angle (°)","风向（°）",-180,180,1]])}
      <h3>{t("Pendulum Chain", "摆锤链参数")}</h3><select aria-label={t("Pendulum chain", "摆锤链")} value={chain?.id ?? ""} onChange={e => setChain(e.target.value)}>
        {rig.physics_chains.map(c => <option key={c.id} value={c.id}>{chainNames[c.id] ?? sample(c.label) ?? c.id}</option>)}</select>{chain && ranges(chain,chainRanges)}</>}
    {tab === 2 && <><h3>{t("Bone Influence", "骨骼影响范围")}</h3><small>{bone?.id ?? t("No bone selected", "未选择骨骼")}</small>
      {bone && ([["radius", t("Radius", "影响半径"), 1, 600], ["falloff", t("Falloff", "衰减指数"), .1, 8]] as const).map(([k,label,min,max]) =>
        <Range key={k} label={label} min={min} max={max} step={k==="radius"?1:.1} value={bone[k]} change={n=>edit(()=>{bone[k]=n; if(auto) weights();})}/>)}
      <Check label={t("Auto Recompute Weights", "自动重算权重")} value={auto} change={() => setAuto(!auto)}/>
      <div className="tools"><button disabled={!bone} onClick={() => edit(weights)}>{t("Recompute Weights", "重算权重")}</button><button disabled={busy} onClick={rebuild}>{t("Rebuild Default Mesh", "重建默认网格")}</button></div>
      <h3>{t("Weight Brush", "权重画笔")}</h3><div className="tools">{(["add","sub","smooth"] as const).map((mode,i) =>
        <button key={mode} aria-pressed={brush.mode===mode} onClick={() => setBrush({...brush,mode})}>{[t("Add", "增加"), t("Subtract", "减去"), t("Smooth", "平滑")][i]}</button>)}</div>
      <Range label={t("Brush Radius", "画笔半径")} min={1} max={400} step={1} value={brush.radius} change={radius=>setBrush({...brush,radius})}/>
      <Range label={t("Brush Strength", "画笔强度")} min={.01} max={1} step={.01} value={brush.strength} change={strength=>setBrush({...brush,strength})}/>
      <h3>{t("Part Parameters", "部件参数")}</h3><small>{part?.id ?? t("No part selected", "未选择部件")}</small>{part && <fieldset disabled={part.locked}>
        {[t("Horizontal Parallax", "水平视差"), t("Vertical Parallax", "垂直视差")].map((label,i) => <Range key={i} label={label} min={-3} max={3} step={.01} value={part.parallax[i]} change={v=>edit(()=>{part.parallax[i]=v;})}/>)}
        {ranges(part,[["lip_tilt_deg","Lip Tilt (°)","唇线倾角（°）",-90,90,1],["anime_overlay_alpha","Anime Hair Overlay","穿发叠加强度",0,1,.01]])}</fieldset>}</>}
    </div></aside>;
}
