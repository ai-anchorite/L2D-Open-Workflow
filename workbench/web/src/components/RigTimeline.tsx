import { useRef, type PointerEvent } from "react";
import { moveKeyframe } from "../engine/rigKinematics";
import type { Channel } from "../engine/rigTypes";
import type { RigEditorProps, SelectedKey } from "./rigEditor";
import { useI18n } from "../i18n";

type KeyDrag = SelectedKey & { startTime: number; startX: number; pointer: number; moved: boolean };
const channels: Channel[] = ["rotation", "position", "stretch"];

export function RigTimeline(props: RigEditorProps) {
  const { t } = useI18n();
  const colorLabel: Record<Channel, string> = {
    rotation: t("Rotation", "旋转"),
    position: t("Position", "位移"),
    stretch: t("Stretch", "拉伸"),
  };
  const { clip, project, time, bone, mode, playing, selectedKey } = props;
  const drag = useRef<KeyDrag | null>(null);
  const animate = mode === "animate" && !!clip.name;
  function scrubRuler(e: PointerEvent<HTMLDivElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    const fraction = Math.max(0, Math.min(1, (e.clientX - box.left) / box.width));
    props.scrub(fraction * clip.duration);
  }
  function select(key: SelectedKey) {
    props.scrub(key.t); props.selectKey(key);
  }
  function beginKey(e: PointerEvent<HTMLButtonElement>, key: SelectedKey) {
    if (!animate || e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.focus({ preventScroll: true });
    select(key);
    // The lane survives a live key retime, even if React replaces the diamond.
    e.currentTarget.parentElement!.setPointerCapture(e.pointerId);
    drag.current = { ...key, startTime: key.t, startX: e.clientX, pointer: e.pointerId, moved: false };
  }
  function moveKey(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d || e.pointerId !== d.pointer || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const dx = e.clientX - d.startX;
    if (!d.moved && Math.abs(dx) < 2) return;
    const target = d.startTime + dx / e.currentTarget.getBoundingClientRect().width * clip.duration;
    const snapped = e.shiftKey ? target : Math.round(target * clip.fps) / clip.fps;
    const siblings = clip.tracks[d.boneId]?.[d.channel] ?? [];
    const index = siblings.findIndex(k => k.t === d.t);
    if (index < 0) return;
    const min = index ? siblings[index - 1].t + .005 : 0;
    const max = siblings[index + 1] ? siblings[index + 1].t - .005 : clip.duration;
    if (max < min || Math.abs(Math.max(min, Math.min(snapped, max)) - d.t) < 1e-9) return;
    let actual = d.t;
    props.edit(draft => { actual = moveKeyframe(draft.clips[clip.name], d.boneId, d.channel, d.t, snapped); }, !d.moved);
    d.t = actual; d.moved = true;
    select({ boneId: d.boneId, channel: d.channel, t: actual });
  }
  const percent = time / clip.duration * 100 + "%";
  const canDelete = animate && (selectedKey || clip.tracks[bone.id]?.[props.tool]?.some(k => Math.abs(k.t - time) <= .005));
  return <section className="rig-timeline" aria-label={t("Keyframe timeline", "关键帧时间表")}>
    <div className="rig-transport">
      <h2>{t("Keyframes", "关键帧")}</h2>
      <div className="rig-button-group">
        <button disabled={!animate} aria-label={t("First frame", "首帧")} title={t("First frame", "首帧")} onClick={() => props.scrub(0)}>Ⅰ◀</button>
        <button disabled={!animate} aria-label={t("Previous frame", "上一帧")} title={t("Previous frame (←)", "上一帧 (←)")} onClick={() => props.scrub(time - 1 / clip.fps)}>◀</button>
        <button className="rig-play" disabled={!animate} aria-label={playing ? t("Pause", "暂停") : t("Play", "播放")} title={t("Play / Pause (Space)", "播放 / 暂停 (Space)")}
          onClick={props.togglePlay} aria-pressed={playing}>{playing ? t("Ⅱ Pause", "Ⅱ 暂停") : t("▶ Play", "▶ 播放")}</button>
        <button disabled={!animate} aria-label={t("Next frame", "下一帧")} title={t("Next frame (→)", "下一帧 (→)")} onClick={() => props.scrub(time + 1 / clip.fps)}>▶</button>
      </div>
      <select aria-label={t("Playback speed", "播放速度")} value={props.speed} onChange={e => props.setSpeed(Number(e.target.value))}>
        <option value={.25}>0.25x</option><option value={.5}>0.5x</option><option value={1}>1.0x</option>
      </select>
      <button className="rig-autokey" disabled={!animate} aria-pressed={props.autoKey} onClick={() => props.setAutoKey(!props.autoKey)}>{t("● Auto-Key", "● 自动 K 帧")}</button>
      <button disabled={!animate} onClick={() => props.insertKey()}>{t("Key (K)", "插帧 (K)")}</button>
      <button disabled={!canDelete} aria-keyshortcuts="Delete" onClick={props.removeKey}>{t("Delete (Del)", "删帧 (Delete)")}</button>
      <output>{time.toFixed(2)}s · F{Math.round(time * clip.fps)} / {Math.round(clip.duration * clip.fps)}</output>
    </div>
    <div className="rig-track-scroll">
      <div className="rig-track-row rig-ruler-row"><div className="rig-track-legend"><i>◆</i>{colorLabel.rotation} <b>◆</b>{colorLabel.position} ◆{colorLabel.stretch}</div>
        <div className="rig-track-body"><div className="rig-ruler" role="slider" tabIndex={0} aria-label={t("Playhead time", "播放头时间")}
          aria-valuemin={0} aria-valuemax={clip.duration} aria-valuenow={Number(time.toFixed(3))}
          onKeyDown={e => {
            if (e.key !== "Home" && e.key !== "End") return;
            e.preventDefault(); props.scrub(e.key === "Home" ? 0 : clip.duration);
          }}
          onPointerDown={e => { if (e.button === 0) { e.currentTarget.setPointerCapture(e.pointerId); scrubRuler(e); } }}
          onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) scrubRuler(e); }}>
          {[0, 1, 2, 3, 4, 5, 6, 7, 8].map(tick => <span key={tick} className="rig-ruler-tick"
            style={{left: tick * 12.5 + "%"}}>{(clip.duration * tick / 8).toFixed(2)}</span>)}
          <i className="rig-playhead-cap" style={{left: percent}}/>
        </div></div>
      </div>
      {project.bones.map(b => <div key={b.id} className="rig-track-row" data-picked={b.id === bone.id}>
        <button className="rig-track-name" aria-pressed={b.id === bone.id} onClick={() => props.selectBone(b.id)}>{b.id}</button>
        <div className="rig-track-body"><div className="rig-key-lane" onPointerMove={moveKey}
          onPointerCancel={() => { drag.current = null; }} onLostPointerCapture={() => { drag.current = null; }}>
          <i className="rig-playhead-line" style={{left: percent}}/>
          {channels.map(channel => clip.tracks[b.id]?.[channel]?.map(k => {
            const key = {boneId: b.id, channel, t: k.t};
            const picked = selectedKey?.boneId === b.id && selectedKey.channel === channel && selectedKey.t === k.t;
            return <button key={channel + k.t} className={"rig-diamond " + channel} aria-pressed={picked}
              aria-label={b.id + " " + colorLabel[channel] + " " + k.t + t("s", " 秒")} title={colorLabel[channel] + " · " + k.t.toFixed(3) + "s"}
              style={{left: k.t / clip.duration * 100 + "%"}} onPointerDown={e => beginKey(e, key)}
              onClick={e => { if (e.detail === 0) select(key); }}>◆</button>;
          }))}
        </div></div>
      </div>)}
    </div>
  </section>;
}
