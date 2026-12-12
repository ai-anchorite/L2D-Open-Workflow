import type { Asset, SlotGroup } from "../engine/types";
import { defaultActor, defaultLights, type CameraKeyframe, type CutsceneActor, type CutsceneConfig, type CutsceneFx, type CutsceneLayer } from "../engine/cutsceneTypes";
import { evaluateCamera, upsertCameraKeyframe } from "../engine/cutsceneEngine";
import { durationOf, performances, type PerformanceId } from "../engine/performances";
import { useId, useState } from "react";

type Props = { cfg: CutsceneConfig; edit: (patch: Partial<CutsceneConfig>) => void; index: number };
function Range({ label, value, min, max, step = 1, onChange }: { label: string; value: number; min: number; max: number; step?: number; onChange: (v: number) => void }) {
  const id = useId();
  return <label className="cs-range" htmlFor={id}><span>{label}</span><output>{Number(value.toFixed(2))}</output>
    <input id={id} aria-label={label} type="range" min={min} max={max} step={step} value={value}
      onChange={e => onChange(e.target.valueAsNumber)} /></label>;
}
function Toggle({ label, on, change, disabled }: { label: string; on: boolean; change: (v: boolean) => void; disabled?: boolean }) {
  return <label className="cs-toggle"><input type="checkbox" checked={on} disabled={disabled} onChange={e => change(e.target.checked)} />{label}</label>;
}
export function LayerActorPanel({ cfg, edit, index, select, portraits, groups, defaults, sequence }: Props & {
  select: (i: number) => void; portraits: Asset[]; groups: SlotGroup[]; defaults: Record<string, string>;
  sequence: PerformanceId[] | null;
}) {
  const actor = cfg.actor ?? { ...defaultActor, asset_id: portraits[0]?.id ?? "" };
  const change = (p: Partial<CutsceneActor>) => edit({ actor: { ...actor, ...p } });
  const length = actor.performance === "sequence"
    ? sequence?.reduce((sum, id) => sum + durationOf(id), 0) ?? 0
    : performances.find(action => action.id === actor.performance)?.duration ?? 0;
  const end = Math.round(((actor.performance_start ?? 0) + length) * 100) / 100;
  return <aside className="cs-side"><h2>景深图层</h2>
    {cfg.layers.map((layer, i) => ({ layer, i })).sort((a, b) => b.layer.z - a.layer.z).map(({ layer, i }) => <div className="cs-layer" key={i}>
      <button aria-label={(layer.visible === false ? "显示" : "隐藏") + layer.file} aria-pressed={layer.visible !== false}
        onClick={() => edit({ layers: cfg.layers.map((l, j) => i === j ? { ...l, visible: l.visible === false } : l) })}>{layer.visible === false ? "○" : "◉"}</button>
      <button aria-pressed={index === i} onClick={() => select(i)}><span>{layer.label ?? layer.file}</span><small>Z {layer.z}</small></button></div>)}
    <h2>活体 L2D 角色</h2><Toggle label="启用角色" on={actor.enabled} disabled={!portraits.length} change={enabled => change({ enabled })} />
    {!portraits.length && <small>资产库中暂无立绘</small>}
    {actor.enabled && <><select aria-label="立绘资产" value={actor.asset_id} onChange={e => change({ asset_id: e.target.value, slots: {} })}>
      {portraits.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}</select>
      {groups.map(g => <fieldset key={g.id}><legend>{g.label}</legend>{g.options.map(o => <button key={o.id}
        aria-pressed={(actor.slots[g.id] ?? defaults[g.id] ?? g.default_option) === o.id}
        onClick={() => change({ slots: { ...actor.slots, [g.id]: o.id } })}>{o.label}</button>)}</fieldset>)}
      <label>表情 <select value={actor.expression} onChange={e => change({ expression: e.target.value as CutsceneActor["expression"] })}>
        {Object.entries({ calm: "平静", happy: "开心", surprised: "惊讶", serious: "严肃" }).map(([k, v]) => <option value={k} key={k}>{v}</option>)}</select></label>
      <label>角色动作 <select value={actor.performance ?? "idle"}
        onChange={e => change({ performance: e.target.value as CutsceneActor["performance"] })}>
        <option value="idle">原有待机</option>
        <option value="sequence">已存编排</option>
        {performances.map(action => <option key={action.id} value={action.id}>{action.label}</option>)}
      </select></label>
      {actor.performance === "sequence" && sequence && <small role="status">
        {sequence.length ? sequence.map(id => performances.find(p => p.id === id)?.label).join(" → ")
          : "该角色暂无编排。请在「对白立绘」中编排动作并保存调校。"}
      </small>}
      {actor.performance && actor.performance !== "idle" && <>
        <Range label="动作开始（秒）" min={0} max={cfg.duration} step={.01}
          value={actor.performance_start ?? 0} onChange={performance_start => change({ performance_start })}/>
        {length > 0 && end > cfg.duration && <>
          <small role="status">场景结束时，动作还剩 {(end - cfg.duration).toFixed(2)} 秒。</small>
          <button onClick={() => edit({duration: end})}>延长场景至 {end.toFixed(2)} 秒</button>
        </>}
        <Toggle label="循环动作" on={actor.performance_loop ?? false}
          change={performance_loop => change({ performance_loop })}/>
      </>}
      <Toggle label="说话口型" on={actor.speaking} change={speaking => change({ speaking })} />
      {([["z", "深度 Z", 200, 5000, 10], ["scale", "缩放", .1, 2, .01], ["waist_wave_amp", "S 波幅度", 0, 2, .01],
      ["rim_light", "恒星轮廓光", 0, 1.5, .01], ["console_glow", "冷光反射", 0, 1.5, .01]] as const).map(([key, label, min, max, step]) =>
        <Range key={key} {...{ label, min, max, step }} value={actor[key]} onChange={v => change({ [key]: v })} />)}
      {(["X", "Y"] as const).map((label, i) => <Range key={label} label={"站位 " + label} min={0} max={1} step={.005}
        value={actor.anchor[i]} onChange={v => change({ anchor: i === 0 ? [v, actor.anchor[1]] : [actor.anchor[0], v] })} />)}</>}
  </aside>;
}

export function CutsceneInspector({ cfg, edit, index, time }: Props & { time: number }) {
  const [tab, setTab] = useState("运镜");
  const light = cfg.lights ?? defaultLights, fx = cfg.fx, l = cfg.layers[index];
  const changeLayer = (p: Partial<CutsceneLayer>) => edit({ layers: cfg.layers.map((layer, i) => i === index ? { ...layer, ...p } : layer) });
  const orbit = cfg.camera_mode !== "keyframes", frames = cfg.camera_keyframes ?? [];
  const frame = frames.find(f => Math.abs(f.t - time) <= .02) ?? { ...evaluateCamera(cfg, time), t: time, ease: "smooth" };
  const changeFrame = (p: Partial<CameraKeyframe>) => edit({ camera_keyframes: upsertCameraKeyframe(frames, { ...frame, ...p }, cfg.duration) });
  return <aside className="cs-side"><div className="cs-tabs">{["运镜", "光源与氛围", "粒子与图层"].map(k => <button key={k} aria-pressed={tab === k} onClick={() => setTab(k)}>{k}</button>)}</div>
    {tab === "运镜" && <><h2>镜头模式</h2><div className="cs-row">{(["orbit", "keyframes"] as const).map((m, i) => <button key={m}
      aria-pressed={m === (cfg.camera_mode ?? "orbit")} onClick={() => edit({
        camera_mode: m, ...(m === "keyframes" && !frames.length ?
          { camera_keyframes: [{ ...evaluateCamera(cfg, time), t: time, ease: "smooth" }] } : {})
      })}>{["经典循环", "关键帧镜头"][i]}</button>)}</div>
      {orbit ? ([["amp_x", "横向振幅", 0, 120, .5], ["amp_y", "纵向振幅", 0, 60, .5], ["dolly_z", "推进距离", 0, 180, 1],
      ["yaw_deg", "偏航角", -8, 8, .01], ["pitch_deg", "俯仰角", -6, 6, .01]] as const).map(([key, label, min, max, step]) => <Range
        key={key} {...{ label, min, max, step }} value={cfg.camera[key]} onChange={v => edit({ camera: { ...cfg.camera, [key]: v } })} />)
        : <><h2>镜头帧 · {time.toFixed(2)} s</h2>{([["x", "横移", -150, 150, 1], ["y", "升降", -100, 100, 1], ["z", "推进", -100, 180, 1],
        ["yaw_deg", "偏航角", -8, 8, .01], ["pitch_deg", "俯仰角", -6, 6, .01], ["zoom", "变焦", .5, 2, .01]] as const).map(([key, label, min, max, step]) =>
          <Range key={key} {...{ label, min, max, step }} value={frame[key]} onChange={v => changeFrame({ [key]: v })} />)}
          <label>出帧缓动 <select value={frame.ease} onChange={e => changeFrame({ ease: e.target.value as CameraKeyframe["ease"] })}>
            {Object.entries({ smooth: "平滑", linear: "线性", ease_in: "渐入", ease_out: "渐出" }).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label></>}
      <Range label="基础变焦" min={.8} max={2} step={.01} value={cfg.base_zoom} onChange={base_zoom => edit({ base_zoom })} /></>}
    {tab === "光源与氛围" && <><h2>恒星照明</h2><Toggle label="启用恒星" on={light.enabled} change={enabled => edit({ lights: { ...light, enabled } })} />
      {(["color", "console_color"] as const).map((key, i) => <label key={key}>{["主恒星色", "操作台冷光色"][i]} <input type="color" value={light[key]} onChange={e => edit({ lights: { ...light, [key]: e.target.value } })} /></label>)}
      {([["intensity", "恒星光强", 0, 2, .01], ["rays", "体积光", 0, 1.5, .01], ["flare", "镜头眩光", 0, 1.5, .01],
      ["z", "恒星深度 Z", 300, 6000, 10], ["console_intensity", "操作台冷光", 0, 1.5, .01], ["pulse_speed", "脉动频率", 0, 3, .01]] as const)
        .map(([key, label, min, max, step]) => <Range key={key} {...{ label, min, max, step }} value={light[key]} onChange={v => edit({ lights: { ...light, [key]: v } })} />)}
      <Range label="电影暗角" value={cfg.vignette} min={0} max={1} step={.01} onChange={vignette => edit({ vignette })} /></>}
    {tab === "粒子与图层" && <><h2>景深粒子</h2><select aria-label="粒子预设" value={fx.type} onChange={e => edit({ fx: { ...fx, type: e.target.value as CutsceneFx["type"] } })}>
      {Object.entries({ none: "关闭", starlight_dust: "星光微尘", canyon_dust: "峡谷沙尘", embers: "余烬", fairy_motes: "萤光", stars: "繁星" }).map(([k, v]) => <option value={k} key={k}>{v}</option>)}</select>
      {([["count", "数量", 0, 400, 1], ["wind_x", "横向风速", -4, 4, .05], ["wind_y", "纵向风速", -4, 4, .05], ["brightness", "亮度", 0, 3, .01]] as const)
        .map(([key, label, min, max, step]) => <Range key={key} {...{ label, min, max, step }} value={fx[key] ?? 1} onChange={v => edit({ fx: { ...fx, [key]: v } })} />)}
      {l && <><h2>{l.label ?? l.file}</h2>
        {([["z", "深度 Z", 200, 6000, 10, 1500], ["opacity", "透明度", 0, 1, .01, 1], ["blur_sigma", "模糊", 0, 8, .1, 0],
        ["offset_x", "水平偏移", -400, 400, 1, 0], ["offset_y", "垂直偏移", -300, 300, 1, 0], ["scale", "图层缩放", .5, 2, .01, 1]] as const)
          .map(([key, label, min, max, step, fallback]) => <Range key={key} {...{ label, min, max, step }} value={l[key] ?? fallback} onChange={v => changeLayer({ [key]: v })} />)}
        {([["bob_x", "水平微动", 30], ["bob_y", "垂直微动", 30], ["rot_deg", "旋转微动", 5], ["alpha_pulse", "透明度脉动", 1]] as const)
          .map(([key, label, max]) => <Range key={key} label={label} min={0} max={max} step={.05} value={l.motion?.[key] ?? 0}
            onChange={v => changeLayer({ motion: { ...l.motion, [key]: v } })} />)}</>}</>}
  </aside>;
}
