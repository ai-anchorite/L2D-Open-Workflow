import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api } from "../api/client";
import type { Asset } from "../engine/types";
import type { BakeOptions, BakeResult, BonePose, Channel, Ease, RigClip, RigPose, RigProject, Vec2 } from "../engine/rigTypes";
import { blendPoses, cloneRigProject, deleteKeyframe, evaluateClip, isValidClipName, renameRigClip, resolveIdleClipName, setKeyframe } from "../engine/rigKinematics";
import { RigActionBar, type Sequence } from "./RigActionBar";
import { RigStage } from "./RigStage";
import { RigInspector } from "./RigInspector";
import { RigOutline } from "./RigOutline";
import { RigTimeline } from "./RigTimeline";
import type { RigEditorProps, SelectedKey } from "./rigEditor";
import { useI18n } from "../i18n";

interface StudioProps { asset: Asset; active: boolean; notify(message: string): void }

export function RigStudio(props: StudioProps) {
  const { t } = useI18n();
  const [initial, setInitial] = useState<RigProject>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setError("");
    api.getRigProject(props.asset.id).then(p => { if (current) setInitial(p); })
      .catch(e => { if (current) setError(String(e)); });
    return () => { current = false; };
  }, [props.asset.id, attempt]);
  if (!initial) return <div className="empty">{error || t("Loading rig project…", "正在读取骨骼工程…")}
    {error && <button onClick={() => setAttempt(attempt + 1)}>{t("Retry", "重新读取")}</button>}</div>;
  return <Editor initial={initial} {...props}/>;
}

function Editor({ initial, asset, active, notify }: StudioProps & { initial: RigProject }) {
  const { t, sample } = useI18n();
  const [project, setProject] = useState(initial);
  const current = useRef(initial);
  const [saved, setSaved] = useState(() => JSON.stringify(initial));
  const dirty = useMemo(() => JSON.stringify(project) !== saved, [project, saved]);
  const history = useRef<{ past: RigProject[]; future: RigProject[] }>({ past: [], future: [] });
  const [clipName, chooseClip] = useState(Object.keys(initial.clips)[0]);
  const [boneId, chooseBone] = useState(initial.bones.find(b => b.id === "Body")?.id ?? initial.bones[0].id);
  const bone = project.bones.find(b => b.id === boneId) ?? project.bones[0];
  // A rig file may contain no clips. The outline and setup tools still work in this state.
  const emptyClip: RigClip = { name: "", tracks: {}, duration: 1, fps: 24, loop: false };
  const clip = project.clips[clipName] ?? Object.values(project.clips)[0] ?? emptyClip;
  const [mode, setMode] = useState<RigEditorProps["mode"]>("animate");
  const [tool, selectTool] = useState<Channel>("rotation");
  const lastTransformTool = useRef<"rotation" | "position">("rotation");
  function setTool(channel: Channel) {
    if (channel !== "stretch") lastTransformTool.current = channel;
    selectTool(channel);
  }
  function toggleStretch() {
    setTool(tool === "stretch" ? lastTransformTool.current : "stretch");
  }
  const [time, setTime] = useState(0);
  const tSec = Math.min(time, clip.duration);
  const [speed, setSpeed] = useState(1);
  const [playing, setPlaying] = useState(false);
  const [autoKey, setAutoKey] = useState(false);
  const [ease, setEase] = useState<Ease>("smooth");
  const [selectedKey, markKey] = useState<SelectedKey | null>(null);
  const [preview, setPreview] = useState<Record<string, Partial<BonePose>>>({});
  const [busy, setBusy] = useState("");
  const inFlight = useRef(false);
  const [bakeOpen, setBakeOpen] = useState(false);
  const pose = useMemo(() => {
    const result: RigPose = evaluateClip(project, clip, tSec);
    if (mode === "setup") {
      for (const id of Object.keys(result)) result[id] = { dx: 0, dy: 0, rotationDeg: 0 };
    } else {
      for (const [id, value] of Object.entries(preview)) Object.assign(result[id] ?? {}, value);
    }
    return result;
  }, [project, clip, tSec, mode, preview]);

  const [sequenceQueue, setQueue] = useState<string[]>([]);
  const [sequence, setSequence] = useState<Sequence | null>(null);
  const sequenceRef = useRef<Sequence | null>(null);
  const [autoIdle, setAutoIdle] = useState(true);
  const [loopQueue, setLoopQueue] = useState(true);
  const [blendDuration, setBlendDuration] = useState(.12);
  const blendRef = useRef<{ from: RigPose; start: number; duration: number; alpha: number } | null>(null);
  const playhead = useRef<{ name: string; time: number; stamp: number } | null>(null);
  const blend = blendRef.current;
  const displayedPose = blend ? blendPoses(blend.from, pose, blend.alpha) : pose;
  const displayedPoseRef = useRef(displayedPose);
  useLayoutEffect(() => { displayedPoseRef.current = displayedPose; }, [displayedPose]);

  function updateSequence(next: Sequence | null) {
    sequenceRef.current = next;
    setSequence(next);
  }
  function stopPlayback() {
    blendRef.current = null;
    playhead.current = null;
    updateSequence(null);
    setPlaying(false);
  }
  function replace(next: RigProject) { current.current = next; setProject(next); }
  function checkpoint() {
    const { past, future } = history.current;
    past.push(cloneRigProject(current.current));
    if (past.length > 40) past.shift();
    future.length = 0;
  }
  function edit(mutate: (draft: RigProject) => void, keepHistory = true) {
    if (inFlight.current) return;
    stopPlayback();
    const draft = cloneRigProject(current.current);
    mutate(draft);
    if (keepHistory) checkpoint();
    replace(draft);
  }
  function restore(direction: "past" | "future") {
    if (inFlight.current) return;
    const next = history.current[direction].pop();
    if (!next) return;
    history.current[direction === "past" ? "future" : "past"].push(cloneRigProject(current.current));
    stopPlayback();
    replace(next);
    setQueue(q => q.filter(name => Object.hasOwn(next.clips, name)));
    const nextClip = Object.hasOwn(next.clips, clip.name) ? next.clips[clip.name] : Object.values(next.clips)[0];
    chooseClip(nextClip?.name ?? "");
    setTime(Math.min(tSec, nextClip?.duration ?? 0));
    setPreview({}); markKey(null);
  }
  function scrub(value: number) {
    stopPlayback(); setPreview({});
    const duration = current.current.clips[clip.name]?.duration ?? clip.duration;
    const next = Math.max(0, Math.min(duration, value));
    setTime(next);
    markKey(k => k && Math.abs(k.t - next) < 0.000001 ? k : null);
  }
  function selectKey(key: SelectedKey | null) {
    markKey(key);
    if (key) { chooseBone(key.boneId); setTool(key.channel); }
  }
  function setClip(name: string) {
    stopPlayback();
    chooseClip(name); setTime(0); setPreview({}); markKey(null);
    setQueue(q => q.filter(n => Object.hasOwn(current.current.clips, n)));
  }
  function createClip(copy: boolean) {
    const prefix = copy ? clip.name + t("_copy", "_副本") : t("clip", "动作");
    let i = 1;
    while (Object.hasOwn(project.clips, prefix + "_" + i)) i++;
    const name = prefix + "_" + i;
    edit(d => { d.clips[name] = { ...clip, name, tracks: copy ? structuredClone(clip.tracks) : {} }; });
    setClip(name);
  }
  function renameClip(name: string) {
    if (!isValidClipName(name) || Object.hasOwn(project.clips, name)) return;
    edit(d => { renameRigClip(d, clip.name, name); });
    setQueue(q => q.map(n => n === clip.name ? name : n));
    chooseClip(name);
  }
  function switchMode(next: typeof mode) {
    stopPlayback(); setMode(next); setPreview({}); markKey(null);
  }
  function beginClip(name: string, from = displayedPoseRef.current, now = performance.now()) {
    blendRef.current = blendDuration ? { from, start: now, duration: blendDuration, alpha: 0 } : null;
    playhead.current = { name, time: 0, stamp: now };
    chooseClip(name); setTime(0); setPlaying(true); setPreview({}); markKey(null);
  }
  function triggerClip(name: string) {
    if (mode === "setup") { setClip(name); return; }
    updateSequence(null);
    beginClip(name);
  }
  function startSequence(names: string[], index: number) {
    updateSequence({ names, index });
    beginClip(names[index]);
  }
  function togglePlay() {
    if (mode !== "animate" || !clip.name) return;
    if (playing) { stopPlayback(); return; }
    const origin = tSec >= clip.duration ? 0 : tSec;
    playhead.current = { name: clip.name, time: origin, stamp: performance.now() };
    setTime(origin); markKey(null); setPreview({}); setPlaying(true);
  }

  // Keep one RAF chain alive across clip changes. Its callback sees committed options.
  const tickRef = useRef<(now: number) => void>(() => {});
  useLayoutEffect(() => {
    tickRef.current = now => {
      const head = playhead.current;
      if (!head) return;
      const clips = current.current.clips, source = clips[head.name];
      const next = head.time + Math.max(0, now - head.stamp) / 1000 * speed;
      const transition = blendRef.current;
      if (transition) {
        transition.alpha = Math.min(1, (now - transition.start) / (1000 * transition.duration));
        if (transition.alpha >= 1) blendRef.current = null;
      }
      const run = sequenceRef.current;
      if (next >= source.duration && (run || !source.loop)) {
        let target: string | null = null;
        if (run) {
          const index = (run.index + 1) % run.names.length;
          if (index || loopQueue) {
            updateSequence({ names: run.names, index });
            target = run.names[index];
          }
        } else if (autoIdle) target = resolveIdleClipName(clips, source.name);
        if (target !== null) {
          let from = displayedPoseRef.current;
          if (blendDuration) {
            const end = evaluateClip(current.current, source, source.duration);
            from = blendRef.current ? blendPoses(blendRef.current.from, end, blendRef.current.alpha) : end;
          }
          beginClip(target, from, now);
        } else { setTime(source.duration); stopPlayback(); }
        return;
      }
      head.time = next % source.duration;
      head.stamp = now;
      setTime(head.time);
    };
  });
  useLayoutEffect(() => {
    if (!active) { stopPlayback(); return; }
    if (!playing) return;
    let raf = requestAnimationFrame(tick);
    function tick(now: number) {
      tickRef.current(now);
      if (playhead.current) raf = requestAnimationFrame(tick);
    }
    return () => cancelAnimationFrame(raf);
  }, [active, playing]);

  function writeKey(target: RigClip, id: string, ch: Channel, value: number | Vec2) {
    // Editing a key's value preserves its interpolation, including the saw's linear spin.
    const existing = target.tracks[id]?.[ch]?.some(k => Math.abs(k.t - tSec) <= .005 + 1e-12);
    setKeyframe(target, id, ch, tSec, value, existing ? undefined : ease);
  }
  function changePose(id: string, ch: Channel, value: number | Vec2, keepHistory = true) {
    if (mode !== "animate" || !clip.name) return;
    stopPlayback();
    if (autoKey) edit(draft => writeKey(draft.clips[clip.name], id, ch, value), keepHistory);
    const patch = ch === "stretch" ? {stretch:Number(value)} : typeof value === "number" ? { rotationDeg: value } : { dx: value[0], dy: value[1] };
    setPreview(prev => {
      const entry = { ...prev[id], ...patch };
      if (autoKey) for (const key of Object.keys(patch) as (keyof BonePose)[]) delete entry[key];
      return { ...prev, [id]: entry };
    });
  }
  function insertKey(channel?: Channel) {
    if (mode !== "animate" || !clip.name) return;
    stopPlayback();
    const id = bone.id, value = pose[id], pending = preview[id];
    const channels = new Set<Channel>([channel ?? tool]);
    if (!channel && pending?.rotationDeg !== undefined) channels.add("rotation");
    if (!channel && pending?.stretch !== undefined) channels.add("stretch");
    if (!channel && pending?.dx !== undefined) channels.add("position");
    edit(draft => {
      for (const ch of channels) writeKey(draft.clips[clip.name], id, ch,
        ch === "rotation" ? value.rotationDeg : ch === "stretch" ? value.stretch ?? 1 : [value.dx, value.dy]);
    });
    setPreview(prev => {
      const entry = { ...prev[id] };
      if (channels.has("stretch")) delete entry.stretch;
      if (channels.has("rotation")) delete entry.rotationDeg;
      if (channels.has("position")) { delete entry.dx; delete entry.dy; }
      return { ...prev, [id]: entry };
    });
  }
  function removeKey() {
    if (mode !== "animate" || !clip.name) return;
    const target = selectedKey ?? { boneId: bone.id, channel: tool, t: tSec };
    if (!clip.tracks[target.boneId]?.[target.channel]?.some(k => Math.abs(k.t - target.t) <= .005)) return;
    edit(draft => { deleteKeyframe(draft.clips[clip.name], target.boneId, target.channel, target.t); });
    markKey(null); stopPlayback(); setPreview({});
  }

  async function run(action: "save" | "export" | "bake", options?: BakeOptions) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(action === "save" ? t("Saving…", "正在保存…") : action === "export" ? t("Exporting…", "正在导出…") : t("Baking…", "正在烘焙…"));
    stopPlayback();
    try {
      const snapshot = current.current, json = JSON.stringify(snapshot);
      if (json !== saved) { await api.putRigProject(asset.id, snapshot); setSaved(json); }
      if (action === "save") notify(t("Rig project saved", "骨骼工程已保存"));
      if (action === "export") {
        const result = await api.exportGodot(asset.id);
        notify(t("Exported ", "已导出 ") + result.res_path);
      }
      if (action === "bake" && options) return await api.bakeSpritesheet(asset.id, options);
    } catch (error) {
      notify(t("Action failed · ", "操作失败 · ") + String(error));
      if (action === "bake") throw error;
    } finally { inFlight.current = false; setBusy(""); }
  }

  useEffect(() => {
    if (!active || bakeOpen || busy) return;
    function shortcut(event: KeyboardEvent) {
      if (event.isComposing || event.altKey || event.target instanceof HTMLElement &&
        (event.target.isContentEditable || event.target.closest('textarea,dialog,input,select,[role="dialog"]'))) return;
      const key = event.key.toLowerCase();
      if (event.ctrlKey || event.metaKey) {
        if (key === "s") void run("save");
        else if (key === "z") restore(event.shiftKey ? "future" : "past");
        else if (key === "y") restore("future");
        else return;
      } else if (!event.shiftKey && /^[1-9]$/.test(key)) {
        const name = Object.keys(project.clips)[Number(key) - 1];
        if (!name || event.repeat) return;
        triggerClip(name);
      } else if (mode === "animate") {
        if (key === " ") { if (!event.repeat) togglePlay(); }
        else if (key === "arrowleft" || key === "arrowright") scrub(tSec + (key === "arrowleft" ? -1 : 1) / clip.fps);
        else if (key === "r" || key === "g") setTool(key === "r" ? "rotation" : "position");
        else if (key === "k") insertKey();
        else if (key === "delete" && !event.shiftKey && !event.repeat) removeKey();
        else return;
      } else return;
      event.preventDefault();
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  });
  const props: RigEditorProps = {
    busy: !!busy,
    project, clip, bone, mode, tool, time: tSec, pose, ease, autoKey, playing, speed, selectedKey,
    selectBone(id) { chooseBone(id); markKey(null); }, selectKey, setClip, createClip, renameClip, setTool, scrub,
    setEase, setAutoKey, toggleStretch, togglePlay, setSpeed, insertKey, removeKey, changePose, edit, checkpoint
  };
  const title = sample(asset.title);
  return <main className="rig-studio">
    <header className="studio-title rig-title">
      <div><small>{t("Skeletal Rig / B", "动作骨骼 / B")}</small><h1 title={title}>{title}</h1></div>
      <div className="rig-modes">{(["animate", "setup"] as const).map(m =>
        <button key={m} aria-pressed={mode === m} onClick={() => switchMode(m)}>{m === "setup" ? t("Setup Rig", "绑定骨架") : t("Animate", "动画 K 帧")}</button>)}</div>
      <span className={dirty ? "dirty" : "muted"} role="status">{busy || (dirty ? t("● Unsaved", "● 未保存") : t("Synced", "已同步"))}</span>
      <button disabled={!history.current.past.length || !!busy} onClick={() => restore("past")}>{t("Undo", "撤销")}</button>
      <button disabled={!history.current.future.length || !!busy} onClick={() => restore("future")}>{t("Redo", "重做")}</button>
      <button className="primary" disabled={!!busy || !dirty} onClick={() => void run("save")}>{t("Save (Ctrl+S)", "保存工程 (Ctrl+S)")}</button>
      <button disabled={!!busy} onClick={() => void run("export")}>{t("Export Godot (.tscn)", "导出 Godot (.tscn)")}</button>
      <button disabled={!!busy || !clip.name} onClick={() => { stopPlayback(); setBakeOpen(true); }}>{t("Bake Spritesheet", "烘焙序列帧")}</button>
    </header>
    <RigActionBar clips={project.clips} clip={clip} time={tSec} animate={mode === "animate"} busy={!!busy}
      queue={sequenceQueue} sequence={sequence} loop={loopQueue} setLoop={setLoopQueue}
      autoIdle={autoIdle} setAutoIdle={setAutoIdle} duration={blendDuration} setDuration={setBlendDuration}
      switchClip={triggerClip} create={() => createClip(false)} start={startSequence} stop={stopPlayback}
      setQueue={names => { stopPlayback(); setQueue(names); }}/>
    <div className="rig-workspace" inert={!!busy}><RigOutline {...props}/>
      <RigStage {...props} displayedPose={displayedPose} active={active} taskDir={asset.task_dir}/><RigInspector {...props}/></div>
    <div className="rig-dock" inert={!!busy}><RigTimeline {...props}/></div>
    {bakeOpen && <BakeDialog names={Object.keys(project.clips)} initialName={clip.name} busy={!!busy}
      close={() => setBakeOpen(false)} bake={options => run("bake", options)}/>}
  </main>;
}

function BakeDialog({ names, initialName, busy, close, bake }: {
  names: string[]; initialName: string; busy: boolean; close(): void;
  bake(options: BakeOptions): Promise<BakeResult | undefined>;
}) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const [clip, setClip] = useState(initialName), [fps, setFps] = useState(24), [size, setSize] = useState("1280x960");
  const [result, setResult] = useState<BakeResult>(), [stamp, setStamp] = useState(0), [error, setError] = useState("");
  useEffect(() => { dialog.current?.showModal(); }, []);
  async function submit() {
    setError(""); setResult(undefined);
    try { setResult(await bake({ clip, fps, size })); setStamp(Date.now()); }
    catch (e) { setError(String(e)); }
  }
  return <dialog className="rig-bake" ref={dialog} aria-labelledby="rig-bake-title"
    onCancel={e => { if (busy) e.preventDefault(); }} onClose={close}>
    <div className="section-head"><h2 id="rig-bake-title">{t("Bake Spritesheet", "烘焙序列帧")}</h2>
      <button disabled={busy} onClick={close}>{t("Close", "关闭")}</button></div>
    <form onSubmit={e => { e.preventDefault(); void submit(); }}><fieldset disabled={busy}>
      <label>{t("Clip", "动作 Clip")}<select value={clip} onChange={e => setClip(e.target.value)}>{names.map(n => <option key={n}>{n}</option>)}</select></label>
      <label>FPS<select aria-label="FPS" value={fps} onChange={e => setFps(+e.target.value)}>{[12,24,30].map(n => <option key={n}>{n}</option>)}</select></label>
      <label>{t("Frame Size", "画幅")}<select value={size} onChange={e => setSize(e.target.value)}><option>1280x960</option><option>1024x768</option></select></label>
      <button className="primary">{t("Start Bake", "开始烘焙")}</button></fieldset></form>
    {busy && <p role="status">{t("Saving project and baking frames…", "正在保存工程并烘焙帧图…")}</p>}{error && <p role="alert">{error}</p>}
    {result && <section><h3>{result.clip} · {t("QA Contact Sheet", "QA 接触表")}</h3>
      <img src={result.qa_contact_url + "?v=" + stamp} alt={t(`${result.clip} baked frames overview`, `${result.clip} 烘焙帧总览`)}/>
      <p>{t(
        `Spritesheet ${result.sheet_size.join(" × ")} · Grid ${result.grid} · Cell ${result.cell_size.join(" × ")} · ${result.frame_count} frames`,
        `透明图集 ${result.sheet_size.join(" × ")} · 排列 ${result.grid} · 单帧 ${result.cell_size.join(" × ")} · ${result.frame_count} 帧`
      )}</p>
      <a target="_blank" rel="noreferrer" href={result.sheet_url + "?v=" + stamp}>{t("Open Spritesheet ↗", "打开透明图集 ↗")}</a>
      <a target="_blank" rel="noreferrer" href={result.manifest_url + "?v=" + stamp}>{t("Open Manifest ↗", "打开帧清单 ↗")}</a></section>}
  </dialog>;
}
