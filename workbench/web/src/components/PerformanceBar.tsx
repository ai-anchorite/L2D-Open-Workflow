import { performances, type PerformanceId } from "../engine/performances";
import { PERFORMANCE_LABELS, useI18n } from "../i18n";
import "./PerformanceBar.css";

interface PerformanceBarProps {
  current: PerformanceId | null;
  progress: number;
  speed: number;
  loop: boolean;
  paused: boolean;
  autoFrame: boolean;
  onFrame(enabled: boolean): void;
  onPlay(id: PerformanceId): void;
  onStop(): void;
  onPause(): void;
  onSeek(seconds: number): void;
  onSpeed(speed: number): void;
  onLoop(loop: boolean): void;
}

export function PerformanceBar({
  current, progress, speed, loop, paused, autoFrame, onFrame, onPlay, onStop, onPause, onSeek, onSpeed, onLoop,
}: PerformanceBarProps) {
  const { locale, t } = useI18n();
  const labels = PERFORMANCE_LABELS[locale];
  const duration = performances.find(action => action.id === current)?.duration ?? 0;
  const seconds = duration * Math.min(1, Math.max(0, progress));
  return <section className="performance-bar" aria-label={t("Quick Perform", "一键表演")}>
    <div className="performance-row">
      <strong>{t("Quick Perform", "一键表演")}</strong>
      <div className="performance-actions">
        {performances.map(({ id, duration }, index) => {
          const active = current === id;
          const label = labels[id];
          return <button key={id} aria-pressed={active} onClick={() => onPlay(id)}
            aria-keyshortcuts={String(index + 1)}
            title={t(`${active ? "Replay" : "Play"} ${label} · ${duration}s (${index + 1})`,
              `${active ? "重播" : "播放"}${label} · ${duration} 秒 (${index + 1})`)}>
            {label}
          </button>;
        })}
      </div>
      <div className="performance-transport">
        <button disabled={!current} onClick={onPause}>{paused ? t("Resume", "继续") : t("Pause", "暂停")}</button>
        <button disabled={!current} onClick={onStop} title={t("Stop performance and return to idle", "停止表演，回到待机")}>{t("Stop", "停止")}</button>
        <input type="range" aria-label={t("Performance progress (s)", "表演进度（秒）")} disabled={!current} min={0} max={duration || 1}
          step={0.01} value={seconds} onChange={event => onSeek(event.target.valueAsNumber)}/>
        <span className="performance-time">{seconds.toFixed(2)} / {duration.toFixed(2)} s</span>
        <select aria-label={t("Playback speed", "表演速度")} title={t("Playback speed", "表演速度")} value={speed}
          onChange={event => onSpeed(Number(event.target.value))}>
          {[0.5, 0.75, 1, 1.25, 1.5].map(rate => <option key={rate} value={rate}>{rate}×</option>)}
        </select>
        <button aria-pressed={loop} onClick={() => onLoop(!loop)} title={t("Loop current performance", "循环播放当前表演")}>{t("Loop", "循环")}</button>
        <button aria-pressed={autoFrame} onClick={() => onFrame(!autoFrame)} title={t("Auto zoom out during wave, surprise, and welcome gestures", "挥手、惊喜和展臂时自动拉远镜头")}>{t("Auto Frame", "自动取景")}</button>
      </div>
    </div>
  </section>;
}
