import { useEffect, useRef, useState, type RefObject } from "react";
import { useI18n } from "../i18n";

type Props = {
  canvas: RefObject<HTMLCanvasElement | null>;
  active: boolean;
  notify: (message: string) => void;
};

function webmType() {
  if (typeof MediaRecorder === "undefined" || !HTMLCanvasElement.prototype.captureStream) return "";
  return ["video/webm;codecs=vp8", "video/webm;codecs=vp9", "video/webm"]
    .find(type => MediaRecorder.isTypeSupported(type)) ?? "";
}

function download(chunks: Blob[]) {
  const url = URL.createObjectURL(new Blob(chunks, { type: "video/webm" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `l2d-performance-${Date.now()}.webm`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export function PortraitRecorder({ canvas, active, notify }: Props) {
  const { t } = useI18n();
  const [mimeType] = useState(webmType);
  const [seconds, setSeconds] = useState<number | null>(null);
  const session = useRef<MediaRecorder | null>(null);

  function stop() {
    const recorder = session.current;
    if (recorder && recorder.state !== "inactive") recorder.stop();
  }

  useEffect(() => {
    if (!active) return;
    function onVisibility() { if (document.hidden) stop(); }
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", stop);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", stop);
      stop();
    };
  }, [active]);

  function start() {
    if (!canvas.current || session.current || !mimeType) return;
    let stream: MediaStream | undefined;
    let timer: number | undefined;
    function release() {
      window.clearInterval(timer);
      stream?.getTracks().forEach(track => track.stop());
      session.current = null;
      setSeconds(null);
    }
    try {
      stream = canvas.current.captureStream(30);
      const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 8_000_000 });
      const chunks: Blob[] = [];
      recorder.onstart = () => {
        if (recorder.state !== "recording") return;
        const started = performance.now();
        setSeconds(0);
        timer = window.setInterval(() => setSeconds(Math.floor((performance.now() - started) / 1000)), 500);
      };
      recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
      recorder.onerror = () => {
        recorder.onstop = null;
        release();
        notify(t("Recording interrupted: browser could not encode WebM", "录制中断，浏览器无法编码 WebM"));
      };
      recorder.onstop = () => {
        release();
        if (!chunks.length) { notify(t("No frames recorded; wait for the portrait to load and try again", "没有录到画面，请等待立绘载入后重试")); return; }
        download(chunks);
        notify(t("Portrait recording download started", "已开始下载立绘录制文件"));
      };
      recorder.start(250);
      session.current = recorder;
      setSeconds(-1);
    } catch (error) {
      release();
      notify(t("Unable to start recording · ", "无法开始录制 · ") + String(error));
    }
  }

  return <button type="button" disabled={!mimeType || !active} aria-pressed={seconds !== null}
    title={mimeType
      ? t("Record portrait canvas only (30 fps silent WebM). Downloads automatically when stopped or leaving preview.",
          "仅录立绘画布，30 fps 无声 WebM。停止或离开预览时自动下载。")
      : t("Current browser does not support WebM canvas recording", "当前浏览器不支持 WebM 画布录制")}
    onClick={seconds === null ? start : stop}>
    {seconds === null ? t("Record", "录制") : seconds < 0 ? t("Starting…", "准备录制…") : t(`Stop & Save ${seconds}s`, `停止并保存 ${seconds}s`)}
  </button>;
}
