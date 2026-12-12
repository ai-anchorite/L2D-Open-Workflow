import { useState } from "react";
import type { Bone, Expression, MeshRig, MotionParams, PhysicsChain, RigPart } from "../engine/types";
import { activeOption, resolveActiveParts, recomputeWeightsForPart, type PaintMode } from "../engine/skinning";
import type { Edit } from "./OutlineSidebar";
import { expressionOffsets } from "../engine/faceSettings";
import type { PerformanceId } from "../engine/performances";
import { PerformanceSequence } from "./PerformanceSequence";
import { FaceControls } from "./FaceControls";

export interface Brush { mode: PaintMode; radius: number; strength: number }
type NumericKeys<T> = { [K in keyof T]-?: NonNullable<T[K]> extends number ? K : never }[keyof T];
type RangeSpec<T> = [NumericKeys<T>, string, number, number, number];
const motionRanges: RangeSpec<MotionParams>[] = [
  ["waist_wave_amp","腰部 S 波振幅",0,3,.05],["waist_wave_speed","腰部 S 波速度",0,4,.05],
  ["waist_counter_ratio","上下身反向比",0,1.5,.05],
  ["bust_bounce","胸部弹性",0,2,.01],["hair_sway","发丝摆幅",0,3,.05],["cloth_sway","衣物摆幅",0,3,.05],
  ["head_yaw_max","左右转头上限（°）",0,65,1],["head_pitch_max","俯仰上限（°）",0,50,1],
  ["head_roll_max","侧倾上限（°）",0,45,1],["face_3d_depth","面部纵深",0,3,.05]
];
const chainNames: Record<string,string> = { back_hair_L:"后发·左链", back_hair_R:"后发·右链", hair_side_L:"左鬓发",
  hair_side_R:"右鬓发", hair_bangs:"前刘海", apron_front:"前围裙", earring_L:"左耳饰", earring_R:"右耳饰" };
const chainRanges: RangeSpec<PhysicsChain>[] = [
  ["stiffness","刚度",1,150,.5],["damping","阻尼",0,25,.1],["reaction","反应强度",0,5,.05],
  ["max_angle_deg","摆角上限（°）",0,90,.5],["gravity_bias","重力偏置",-3,3,.05],["wind_scale","风力倍率",0,5,.05]
];
const expressions = { calm:"平静", happy:"开心", surprised:"惊讶", serious:"严肃" } as const;
const offsets = { brow_y:"眉高", brow_angle:"眉角", mouth_smile:"微笑", mouth_open_bias:"张嘴", eye_open_bias:"睁眼" };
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
  const [tab,setTab] = useState(0), [chainId,setChain] = useState("");
  const chain = rig.physics_chains.find(c => c.id === chainId) ?? rig.physics_chains[0];
  const motion = rig.motion_params;
  function ranges<T extends object>(obj:T, specs:RangeSpec<T>[]) {
    return specs.map(([k,label,min,max,step]) => <Range key={String(k)} label={label} min={min} max={max} step={step}
      value={Number(obj[k] ?? 1)} change={v => edit(() => Object.assign(obj,{[k]:v}))}/>);
  }
  function weights() {
    for (const p of resolveActiveParts(rig)) if (bone && !p.locked && p.mesh.deform_mode === "lbs" && p.mesh.bone_ids.includes(bone.id))
      recomputeWeightsForPart(p,rig.bones);
  }
  return <aside className="tuning"><h2>调校面板</h2><div className="tabs">{["动作与表情","发丝与物理","骨骼与权重"].map((t,i) =>
    <button key={t} aria-pressed={i===tab} onClick={() => setTab(i)}>{t}</button>)}</div>
    <div className="tune-scroll" onPointerDown={e => { if (e.target instanceof HTMLInputElement && e.target.type === "range") begin(); }}
      onPointerUp={end} onPointerCancel={end} onBlur={end}>
    {tab === 0 && <>
      <PerformanceSequence rig={rig} edit={edit} disabled={busy} onPlay={playSequence}/>
      <FaceControls rig={rig} edit={edit} begin={begin} end={end}/>
      <h3>表情预设</h3><div className="tools">{(Object.keys(expressions) as (keyof typeof expressions)[]).map(k =>
        <button key={k} aria-pressed={motion.active_expression === k} onClick={() => edit(() => { motion.active_expression=k; })}>{expressions[k]}</button>)}</div>
      {!!rig.slot_groups?.length && <section className="appearance-slots"><h3>造型与换装</h3>
      {rig.slot_groups.map(group => <fieldset key={group.id}><legend>{group.label}</legend><div>
        {group.options.map(option => <button key={option.id} aria-pressed={activeOption(rig, group)?.id === option.id}
          onClick={() => selectSlot(group.id, option.id)}>{option.label}</button>)}
      </div></fieldset>)}</section>}<h3>动作驱动</h3><div className="checks">
      {([["mouse_follow","鼠标跟随"],["auto_breath","自动呼吸"],["auto_blink","自动眨眼"],["speaking","说话口型"],["waist_wave_enabled","腰部 S 波"]] as const).map(([k,t]) =>
        <Check key={k} label={t} value={motion[k]} change={() => edit(() => { motion[k] = !motion[k]; })}/>)}
      </div><Check label="自动大动态演示" value={demo} change={() => setDemo(!demo)}/>
      {ranges(motion,motionRanges)}
      <h3>表情叠加偏移</h3>{(Object.keys(offsets) as (keyof Expression)[]).map(k => <Range key={k} label={offsets[k]} min={-1} max={1} step={.01}
        value={expressionOffsets(rig)?.[k] ?? 0} change={v => edit(() => { rig.character_overrides.expression_offsets={...expressionOffsets(rig),[k]:v}; })}/>)}</>}
    {tab === 1 && <><h3>全局风场</h3>{ranges(motion,[["wind_strength","风力",0,4,.01],["wind_angle_deg","风向（°）",-180,180,1]])}
      <h3>摆锤链参数</h3><select aria-label="摆锤链" value={chain?.id ?? ""} onChange={e => setChain(e.target.value)}>
        {rig.physics_chains.map(c => <option key={c.id} value={c.id}>{chainNames[c.id] ?? c.id}</option>)}</select>{chain && ranges(chain,chainRanges)}</>}
    {tab === 2 && <><h3>骨骼影响范围</h3><small>{bone?.id ?? "未选择骨骼"}</small>
      {bone && ([["radius","影响半径",1,600],["falloff","衰减指数",.1,8]] as const).map(([k,label,min,max]) =>
        <Range key={k} label={label} min={min} max={max} step={k==="radius"?1:.1} value={bone[k]} change={n=>edit(()=>{bone[k]=n; if(auto) weights();})}/>)}
      <Check label="自动重算权重" value={auto} change={() => setAuto(!auto)}/>
      <div className="tools"><button disabled={!bone} onClick={() => edit(weights)}>重算权重</button><button disabled={busy} onClick={rebuild}>重建默认网格</button></div>
      <h3>权重画笔</h3><div className="tools">{(["add","sub","smooth"] as const).map((mode,i) =>
        <button key={mode} aria-pressed={brush.mode===mode} onClick={() => setBrush({...brush,mode})}>{["增加","减去","平滑"][i]}</button>)}</div>
      <Range label="画笔半径" min={1} max={400} step={1} value={brush.radius} change={radius=>setBrush({...brush,radius})}/>
      <Range label="画笔强度" min={.01} max={1} step={.01} value={brush.strength} change={strength=>setBrush({...brush,strength})}/>
      <h3>部件参数</h3><small>{part?.id ?? "未选择部件"}</small>{part && <fieldset disabled={part.locked}>
        {["水平视差","垂直视差"].map((label,i) => <Range key={label} label={label} min={-3} max={3} step={.01} value={part.parallax[i]} change={v=>edit(()=>{part.parallax[i]=v;})}/>)}
        {ranges(part,[["lip_tilt_deg","唇线倾角（°）",-90,90,1],["anime_overlay_alpha","穿发叠加强度",0,1,.01]])}</fieldset>}</>}
    </div></aside>;
}
