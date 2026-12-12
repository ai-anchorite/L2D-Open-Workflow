import { useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import type { BakeVideoResult, CutsceneConfig } from "../engine/cutsceneTypes";
import type { CutsceneRenderer } from "../engine/cutsceneRenderer";

function recordingType() {
  if (typeof MediaRecorder === "undefined" || !HTMLCanvasElement.prototype.captureStream) return "";
  return ["video/webm;codecs=vp8", "video/webm;codecs=vp9", "video/webm"].find(t => MediaRecorder.isTypeSupported(t)) ?? "";
}
async function record(renderer: CutsceneRenderer, cfg: CutsceneConfig, mimeType: string, signal: AbortSignal) {
  renderer.render(cfg, 0, 0);
  const stage = renderer.getCanvas();
  const stream = stage.captureStream(60);
  try {
    const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 12_000_000 });
    const chunks: Blob[] = [];
    return await new Promise<Blob>((resolve, reject) => {
      let raf = 0, start = 0, last = 0, started = false;
      const deadline = performance.now() + 15000;
      const cleanup = () => { cancelAnimationFrame(raf); signal.removeEventListener("abort", cancel); document.removeEventListener("visibilitychange", visibility); };
      function fail(reason: unknown) {
        cleanup();
        if (recorder.state !== "inactive") recorder.stop();
        reject(reason);
      }
      function cancel() { fail(Error("录制已中断")); }
      function visibility() { if (document.hidden) cancel(); }
      function tick(now: number) {
        if (!started && now > deadline) { fail(Error("视频编码器启动超时")); return; }
        if (!start && started) start = last = now;
        const t = start ? (now - start) / 1000 : 0;
        try {
          renderer.render(cfg, Math.min(t, cfg.duration), last ? (now - last) / 1000 : 0);

          last = now;
          if (t >= cfg.duration) raf = requestAnimationFrame(() => recorder.stop()); else raf = requestAnimationFrame(tick);
        } catch (e) { fail(e); }
      }
      recorder.onstart = () => { started = true; };
      recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
      recorder.onerror = () => { cancel(); };
      recorder.onstop = () => { cleanup(); resolve(new Blob(chunks, { type: "video/webm" })); };
      recorder.start(); signal.addEventListener("abort", cancel); document.addEventListener("visibilitychange", visibility);
      if (signal.aborted || document.hidden) cancel(); else raf = requestAnimationFrame(tick);
    });
  } finally { stream.getTracks().forEach(track => track.stop()); }
}

export function CutsceneExport({ id, cfg, renderer, close, onSaved }: {
  id: string; cfg: CutsceneConfig; renderer: CutsceneRenderer | null;
  close: () => void; onSaved: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null), control = useRef<AbortController | null>(null);
  const animate = cfg.actor?.enabled && cfg.actor.performance && cfg.actor.performance !== "idle";
  const [mode, setMode] = useState(animate && recordingType() ? "live" : "bake"), [ogv, setOgv] = useState(false), [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false), [result, setResult] = useState<BakeVideoResult>(), [stamp, setStamp] = useState(0);
  const mime = recordingType();
  useEffect(() => { dialog.current?.showModal(); return () => control.current?.abort(); }, []);
  async function run() {
    if (busy) return;
    const controller = new AbortController(); control.current = controller;
    setBusy(true); setResult(undefined);
    try {
      if (!renderer?.ready(cfg)) throw Error("场景素材尚未就绪，请等待加载或检查素材错误");
      setStatus("正在保存场景…");
      const snapshot = mode === "bake" && cfg.actor?.enabled ? renderer.captureActorSnapshotPng() : undefined;
      await api.putSceneConfig(id, cfg); if (controller.signal.aborted) return; onSaved();
      let output: BakeVideoResult;
      if (mode === "bake") {
        setStatus("正在烘焙视频…"); output = await api.bakeVideo(id, { ogv, actor_snapshot_b64: snapshot });
      } else {
        setStatus("正在录制完整周期，请保持页面可见…");
        const blob = await record(renderer, cfg, mime, controller.signal);
        if (controller.signal.aborted) return;
        setStatus("正在转码并生成 QA 接触表…"); output = await api.transcodeVideo(id, blob, ogv);
      }
      if (!controller.signal.aborted) { setStamp(Date.now()); setResult(output); setStatus("导出完成"); }
    } catch (e) { if (!controller.signal.aborted) setStatus(String(e)); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  }
  const fresh = (url: string) => url + (url.includes("?") ? "&" : "?") + "v=" + stamp;
  return <dialog ref={dialog} className="cs-export" onCancel={e => { if (busy) e.preventDefault(); else close(); }}>
    <div className="section-head"><h2>导出视频</h2><button disabled={busy} onClick={close}>关闭</button></div>
    <fieldset disabled={busy}><label><input type="radio" checked={mode === "bake"} onChange={() => setMode("bake")} />服务端精准烘焙</label>
      <label><input type="radio" disabled={!mime} checked={mode === "live"} onChange={() => setMode("live")} />实机录制活体演出</label>
      {!mime && <small>此浏览器缺少 WebM 舞台录制支持</small>}
      {animate && mode === "bake" && <small>精准烘焙使用当前角色静帧。选择实机录制可导出角色动作。</small>}
      <label><input type="checkbox" checked={ogv} onChange={e => setOgv(e.target.checked)} />同时导出 OGV</label></fieldset>
    <button className="primary" disabled={busy} onClick={run}>保存场景并导出</button><p role="status">{status}</p>
    {result && <><video controls loop src={fresh(result.mp4_url)} /><div className="cs-row"><a download href={fresh(result.mp4_url)}>下载 MP4</a>
      {result.ogv_url && <a download href={fresh(result.ogv_url)}>下载 OGV</a>}<small>{result.frames} 帧 · {result.fps} fps</small></div>
      {result.keyframes_url && <img src={fresh(result.keyframes_url)} alt="四帧 QA 接触表" />}</>}
  </dialog>;
}
