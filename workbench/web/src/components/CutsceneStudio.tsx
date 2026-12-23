import { useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import type { Asset, SlotGroup } from "../engine/types";
import type { CutsceneConfig } from "../engine/cutsceneTypes";
import type { PerformanceId } from "../engine/performances";
import { CAMERA_PRESETS, clamp, evaluateCamera, upsertCameraKeyframe, moveCameraKeyframe, deleteCameraKeyframe, unprojectPoint, type Point } from "../engine/cutsceneEngine";
import { CutsceneRenderer } from "../engine/cutsceneRenderer";
import { LayerActorPanel, CutsceneInspector } from "./CutsceneControls";
import { CutsceneExport } from "./CutsceneExport";
import { CAMERA_PRESET_LABELS, localizeEngineText, useI18n } from "../i18n";
import "./CutsceneStudio.css";

type Draft = { cfg: CutsceneConfig; saved: CutsceneConfig; past: CutsceneConfig[]; future: CutsceneConfig[] };
export type CutsceneDrafts = Map<string, Draft>;
type Props = { asset: Asset; assets: Asset[]; select: (id: string) => void; drafts: CutsceneDrafts; notify: (s: string) => void };

export function CutsceneStudio(props: Props) {
  const { t } = useI18n();
  const { asset, drafts } = props;
  const [initial, setInitial] = useState(drafts.get(asset.id)), [error, setError] = useState(""), [retry, setRetry] = useState(0);
  useEffect(() => {
    if (initial) return;
    let current = true;
    api.getSceneConfig(asset.id).then(cfg => { if (current) setInitial({ cfg, saved: cfg, past: [], future: [] }); })
      .catch(e => { if (current) setError(String(e)); });
    return () => { current = false; };
  }, [asset.id, initial, retry]);
  return initial ? <Editor {...props} initial={initial} /> : <div className="empty">{error || t("Loading scene configuration…", "正在读取过场配置…")}
    {error && <button onClick={() => { setError(""); setRetry(retry + 1); }}>{t("Retry", "重试")}</button>}</div>;
}

function Editor({ asset, assets, select, drafts, notify, initial }: Props & { initial: Draft }) {
  const { locale, t, sample } = useI18n();
  const localeRef = useRef(locale);
  localeRef.current = locale;
  const presetLabels = CAMERA_PRESET_LABELS[locale];
  const [draft, setDraft] = useState(initial), { cfg } = draft;
  const now = useRef(0), [time, setTime] = useState(0), [playing, play] = useState(true);
  const [index, setIndex] = useState(0), [parallax, setParallax] = useState(false), [anchor, setAnchor] = useState(false), [safe, setSafe] = useState(false);
  const [exporting, setExport] = useState(false), [ready, setReady] = useState(false), [saving, setSaving] = useState(false);
  const [groups, setGroups] = useState<SlotGroup[]>([]), [defaults, setDefaults] = useState<Record<string, string>>({});
  const [sequence, setSequence] = useState<PerformanceId[] | null>(null);
  const host = useRef<HTMLDivElement>(null), sun = useRef<HTMLButtonElement>(null), renderer = useRef<CutsceneRenderer | null>(null);
  const mouse = useRef<Point>([0, 0]), drag = useRef(false), groupEdit = useRef(false), groupStart = useRef<CutsceneConfig | null>(null);
  const live = useRef({ cfg, playing, parallax, exporting }); live.current = { cfg, playing, parallax, exporting };
  const portraits = assets.filter(a => a.category === "portrait");
  useEffect(() => { drafts.set(asset.id, draft); }, [draft, asset.id, drafts]);
  useEffect(() => {
    const canvas = document.createElement("canvas"), container = host.current!;
    container.prepend(canvas);
    let engine: CutsceneRenderer;
    try {
      engine = new CutsceneRenderer(canvas, initial.cfg, asset.task_dir, assets.filter(a => a.category === "portrait"),
        (g, d, actions) => { setGroups(g); setDefaults(d); setSequence(actions); },
        msg => notify(localizeEngineText(msg, localeRef.current)));
      renderer.current = engine;
    } catch (e) { notify(localizeEngineText(String(e), localeRef.current)); canvas.remove(); return; }
    let raf = 0, last = 0, published = 0;
    function tick(n: number) {
      const { cfg, playing, parallax, exporting } = live.current, dt = last ? (n - last) / 1000 : 0; last = n;
      if (!exporting) {
        if (playing) now.current = (now.current + dt) % cfg.duration;
        const star = engine.render(cfg, now.current, dt, parallax ? mouse.current : [0, 0]);
        if (sun.current) { sun.current.style.left = 100 * star[0] / cfg.width + "%"; sun.current.style.top = 100 * star[1] / cfg.height + "%"; }
        if (n - published >= 80) { published = n; setTime(now.current); setReady(!!engine.ready(cfg)); }
      }
      raf = requestAnimationFrame(tick);
    }
    raf = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(raf); renderer.current = null; engine.dispose(); canvas.remove(); };
  }, [asset.id, asset.task_dir, assets, initial.cfg, notify]);
  function seek(tSec: number) { now.current = clamp(tSec, 0, cfg.duration); setTime(now.current); play(false); }
  function edit(p: Partial<CutsceneConfig>) {
    const start = groupEdit.current ? groupStart.current : null;
    setDraft(d => {
      const past = start && d.past.at(-1) === start ? d.past : [...d.past.slice(-79), start ?? d.cfg];
      return { ...d, past, cfg: { ...d.cfg, ...p }, future: [] };
    });
  }
  function undo() { setDraft(d => d.past.length ? { ...d, cfg: d.past.at(-1)!, past: d.past.slice(0, -1), future: [d.cfg, ...d.future] } : d); }
  function redo() { setDraft(d => d.future.length ? { ...d, cfg: d.future[0], past: [...d.past, d.cfg], future: d.future.slice(1) } : d); }
  async function save() {
    if (saving) return;
    setSaving(true);
    try { await api.putSceneConfig(asset.id, cfg); setDraft(d => ({ ...d, saved: cfg })); notify(t("Scene saved", "过场场景已保存")); }
    catch (e) { notify(String(e)); } finally { setSaving(false); }
  }
  const frames = cfg.camera_keyframes ?? [], activeFrame = frames.findIndex(f => Math.abs(f.t - time) <= .02);
  function keyframe() {
    const tSec = now.current; seek(tSec);
    edit({
      camera_mode: "keyframes", camera_keyframes: upsertCameraKeyframe(frames, {
        ...evaluateCamera(cfg, tSec), t: tSec, ease:
          frames.find(f => Math.abs(f.t - tSec) <= .02)?.ease ?? "smooth"
      }, cfg.duration)
    });
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (exporting) return;
      if ((e.ctrlKey || e.metaKey) && e.code === "KeyS") { e.preventDefault(); void save(); return; }
      if ((e.target as HTMLElement)?.matches("input,select,textarea,[contenteditable=true]")) return;
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.code === "Space") { e.preventDefault(); play(v => !v); }
      if (e.code === "KeyK") { e.preventDefault(); keyframe(); }
    }
    window.addEventListener("keydown", key); return () => window.removeEventListener("keydown", key);
  });
  useEffect(() => {
    const reset = () => { groupEdit.current = false; groupStart.current = null; };
    window.addEventListener("pointerup", reset); window.addEventListener("pointercancel", reset);
    return () => { window.removeEventListener("pointerup", reset); window.removeEventListener("pointercancel", reset); };
  }, []);
  function placeLight(e: React.PointerEvent) {
    if (!cfg.lights) return;
    const r = host.current!.getBoundingClientRect(), cam = evaluateCamera(cfg, now.current, parallax ? mouse.current : [0, 0]);
    const pos = unprojectPoint([(e.clientX - r.left) * cfg.width / r.width, (e.clientY - r.top) * cfg.height / r.height], cfg.lights.z,
      cfg.width, cfg.height, cfg.focal_length, cam, cfg.base_zoom);
    edit({ lights: { ...cfg.lights, pos } });
  }
  const rail = useRef<HTMLDivElement>(null);
  const railTime = (x: number) => { const r = rail.current!.getBoundingClientRect(); return clamp((x - r.left) / r.width, 0, 1) * cfg.duration; };
  const activeLayer = cfg.layers[index];
  return <main className="cs" onPointerDownCapture={() => { groupEdit.current = true; groupStart.current = cfg; }}>
    <header className="cs-head"><h1>{t("Cutscene", "过场演出")}</h1><select aria-label={t("Cutscene asset", "过场资产")} disabled={saving} value={asset.id} onChange={e => select(e.target.value)}>
      {assets.filter(a => a.category === "cutscene").map(a => <option key={a.id} value={a.id}>{sample(a.title)}</option>)}</select>
      <small>{draft.saved === cfg ? t("Saved", "已保存") : t("Unsaved changes", "有未保存编辑")}</small><div className="cs-row"><button disabled={!draft.past.length} onClick={undo}>{t("Undo", "撤销")}</button>
        <button disabled={!draft.future.length} onClick={redo}>{t("Redo", "重做")}</button><button disabled={saving} onClick={save}>{t("Save Scene", "保存场景")}</button>
        <button className="primary" disabled={!ready || saving} onClick={() => setExport(true)}>{t("Export Video (MP4/OGV)", "导出视频 (MP4/OGV)")}</button></div></header>
    <div className="cs-work"><LayerActorPanel {...{ cfg, edit, index, portraits, groups, defaults, sequence }} select={setIndex} />
      <section className="cs-center"><div className="cs-tools">{([
        [t("Mouse Parallax", "鼠标微视差"), parallax, setParallax],
        [t("Light Anchor ☀", "光源锚点 ☀"), anchor, setAnchor],
        [t("Safe Frame", "安全框"), safe, setSafe],
      ] as const)
        .map(([label, on, set], idx) => <button key={idx} aria-pressed={on} onClick={() => set(!on)}>{label}</button>)}</div>
        <div className="cs-screen"><div className="cs-film" ref={host} onPointerMove={e => {
          if (drag.current) return; const r = e.currentTarget.getBoundingClientRect();
          mouse.current = [((e.clientX - r.left) / r.width - .5) * 16, ((e.clientY - r.top) / r.height - .5) * 9];
        }} onPointerLeave={() => { if (!drag.current) mouse.current = [0, 0]; }}>
          {safe && <div className="cs-safe"><span>{activeLayer?.label ? sample(activeLayer.label) : activeLayer?.file} · Z {activeLayer?.z}</span></div>}
          {anchor && cfg.lights?.enabled && <button className="cs-sun" aria-label={t("Drag star light source", "拖拽恒星光源")} ref={sun}
            onPointerDown={e => { drag.current = true; play(false); e.currentTarget.setPointerCapture(e.pointerId); }}
            onPointerMove={e => { if (drag.current) placeLight(e); }} onLostPointerCapture={() => { drag.current = false; }}>☀</button>}
        </div></div><div className="cs-presets"><small>{t("Camera Presets", "运镜预设")}</small>{Object.entries(CAMERA_PRESETS).map(([k, camera]) =>
          <button key={k} onClick={() => edit({ camera_mode: "orbit", camera })}>{presetLabels[k] ?? k}</button>)}</div>
      </section><div onPointerDownCapture={() => { if (cfg.camera_mode === "keyframes") play(false); }} className="cs-inspector">
        <CutsceneInspector {...{ cfg, edit, index, time }} /></div></div>
    <section className="cs-time"><div className="cs-row"><strong>{t("Camera Timeline", "镜头时间轴")}</strong><button onClick={() => play(!playing)}>{playing ? t("Pause", "暂停") : t("Play", "播放")} (Space)</button>
      <button onClick={() => seek(0)}>{t("First", "首帧")}</button><button onClick={() => seek(now.current - 1 / cfg.fps)}>{t("Prev", "上一帧")}</button><button onClick={() => seek(now.current + 1 / cfg.fps)}>{t("Next", "下一帧")}</button>
      <output>{time.toFixed(2)} / {cfg.duration.toFixed(2)} s</output><button onClick={keyframe}>{t("Key Camera (K)", "打镜头帧 (K)")}</button><button disabled={activeFrame < 0}
        onClick={() => edit({ camera_keyframes: deleteCameraKeyframe(frames, activeFrame) })}>{t("Delete Key", "删镜头帧")}</button></div>
      <div className="cs-rail" ref={rail} onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); seek(railTime(e.clientX)); }}
        onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) seek(railTime(e.clientX)); }}>
        {Array.from({ length: 6 }, (_, i) => <small key={i} style={{ left: i * 20 + "%" }}>{+(cfg.duration * i / 5).toFixed(2)}s</small>)}
        <i style={{ left: time / cfg.duration * 100 + "%" }} />{frames.map((f, i) => <button key={i} className="cs-diamond" title={f.t.toFixed(2) + " s"}
          aria-label={t(`Camera keyframe ${i + 1}`, `镜头帧 ${i + 1}`)} style={{ left: f.t / cfg.duration * 100 + "%" }} onPointerDown={e => { e.stopPropagation(); e.currentTarget.setPointerCapture(e.pointerId); seek(f.t); }}
          onPointerMove={e => {
            if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
            const next = moveCameraKeyframe(frames, i, railTime(e.clientX), cfg.duration); edit({ camera_keyframes: next }); seek(next[i].t);
          }} />)}</div></section>
    {exporting && <CutsceneExport id={asset.id} cfg={cfg} renderer={renderer.current} close={() => setExport(false)} onSaved={() => setDraft(d => ({ ...d, saved: cfg }))} />}
  </main>;
}
