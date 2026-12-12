import type { KeyboardEvent, PointerEvent } from "react";
import type { MeshRig, Vec2 } from "../engine/types";
import type { Edit } from "./OutlineSidebar";
import "./FaceControls.css";

import { faceEnabled } from "../engine/faceDeformers";
import { faceControls, setFaceControls, visemes, type FaceAdjustment } from "../engine/faceSettings";

type Gesture = { begin: () => void; end: () => void };
type PadProps = Gesture & {
  label: string;
  value?: Vec2;
  change: (point?: Vec2) => void;
};

const bounded = (n: number) => Math.round(Math.max(-1, Math.min(1, n)) * 100) / 100;

function DirectionPad({ label, value, change, begin, end }: PadProps) {
  const [x, y] = value ?? [0, 0];
  function drag(event: PointerEvent<HTMLButtonElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    const nextX = bounded(2 * (event.clientX - box.left) / box.width - 1);
    const nextY = bounded(2 * (event.clientY - box.top) / box.height - 1);
    if (!value || nextX !== x || nextY !== y) change([nextX, nextY]);
  }
  function adjust(event: KeyboardEvent<HTMLButtonElement>) {
    const step = event.shiftKey ? .2 : .05;
    switch (event.key) {
      case "ArrowLeft": change([bounded(x - step), y]); break;
      case "ArrowRight": change([bounded(x + step), y]); break;
      case "ArrowUp": change([x, bounded(y - step)]); break;
      case "ArrowDown": change([x, bounded(y + step)]); break;
      case "Home": change([0, 0]); break;
      case "Escape": if (value) change(); break;
      default: return;
    }
    event.preventDefault();
  }
  const status = value ? `${x.toFixed(2)}, ${y.toFixed(2)}` : "自动";
  return <div>
    <div className="face-pad-label">{label}<output>{status}</output></div>
    <button type="button" className="face-pad" data-manual={!!value}
      aria-label={label} aria-description={status + "。方向键调整，Home 居中，Esc 恢复自动。"}
      title="拖动或用方向键调整，Home 居中，Esc 恢复自动"
      onKeyDown={adjust}
      onClick={e => { if (e.detail === 0) change(value ? undefined : [0, 0]); }}
      onPointerDown={e => {
        if (!e.isPrimary || e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.focus({ preventScroll: true });
        e.currentTarget.setPointerCapture(e.pointerId);
        begin();
        drag(e);
      }}
      onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) drag(e); }}
      onLostPointerCapture={end}>
      <span style={{ left: (x + 1) * 50 + "%", top: (y + 1) * 50 + "%" }} />
    </button>
  </div>;
}

type Props = Gesture & { rig: MeshRig; edit: Edit };

export function FaceControls({ rig, edit, begin, end }: Props) {
  const settings = faceControls(rig);
  const enabled = faceEnabled(rig);
  function change(patch: FaceAdjustment) {
    edit(() => setFaceControls(rig, patch));
  }
  function set(key: keyof FaceAdjustment, value?: number | Vec2) {
    change({ [key]: value });
  }
  return <details className="face-controls" open>
    <summary>面部控制</summary>
    <div className="face-pads">
      <DirectionPad label="朝向" value={settings?.turn} change={point => set("turn", point)} begin={begin} end={end}/>
      <DirectionPad label="视线" value={settings?.gaze} change={point => set("gaze", point)} begin={begin} end={end}/>
    </div>
    {(["eyeL", "eyeR"] as const).map((key, index) =>
      <label key={key} className="face-eye">
        {index === 0 ? "左眼" : "右眼"}
        <input type="range" min={0} max={1.2} step={.01} value={settings?.[key] ?? 1}
          aria-label={index === 0 ? "左眼开度" : "右眼开度"}
          onChange={e => set(key, e.target.valueAsNumber)}/>
        <output>{settings?.[key]?.toFixed(2) ?? "自动"}</output>
      </label>)}
    <details className="face-articulation">
      <summary>口型与眉形</summary>
      <div className="face-vowels" role="group" aria-label="元音口型">
        {Object.entries(visemes).map(([vowel, shape]) =>
          <button type="button" key={vowel} title={vowel + " 口型"}
            aria-pressed={settings?.mouthOpen === shape.mouthOpen && settings.mouthSmile === shape.mouthSmile &&
              settings.mouthRound === shape.mouthRound}
            onClick={() => change(shape)}>{vowel}</button>)}
      </div>
      {!enabled && <small>启用面部变形后，圆唇参数才会生效。</small>}
      {([["mouthOpen","张嘴"], ["mouthSmile","微笑"], ["mouthRound","圆唇"],
         ["browY","眉高"], ["browAngle","眉角"]] as const).map(([key,label]) =>
        <label key={key} className="face-eye">
          {label}
          <input type="range" min={key === "mouthOpen" ? 0 : -1} max={1} step={.01}
            aria-label={label} disabled={key === "mouthRound" && !enabled}
            value={settings?.[key] ?? 0} onChange={e => set(key, e.target.valueAsNumber)}/>
          <output>{settings?.[key]?.toFixed(2) ?? "自动"}</output>
        </label>)}
      <div className="face-releases">
        <button type="button"
          disabled={settings?.mouthOpen === undefined && settings?.mouthSmile === undefined && settings?.mouthRound === undefined}
          onClick={() => change({ mouthOpen: undefined, mouthSmile: undefined, mouthRound: undefined })}>恢复自动口型</button>
        <button type="button" disabled={settings?.browY === undefined && settings?.browAngle === undefined}
          onClick={() => change({ browY: undefined, browAngle: undefined })}>恢复自动眉形</button>
      </div>
    </details>
    <button type="button" className="face-reset" disabled={!settings}
      onClick={() => edit(() => { delete rig.character_overrides.face_controls; })}>恢复自动控制</button>
  </details>;
}
