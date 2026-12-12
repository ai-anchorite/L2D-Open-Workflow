import { useState } from "react";
import { performances, readSequence, type PerformanceId } from "../engine/performances";
import type { MeshRig } from "../engine/types";
import type { Edit } from "./OutlineSidebar";
import "./PerformanceSequence.css";

type Props = {
  rig: MeshRig;
  edit: Edit;
  onPlay: (ids: PerformanceId[]) => void;
  disabled: boolean;
};

const maxSteps = 16;
const byId = new Map(performances.map(action => [action.id, action] as const));

export function PerformanceSequence({ rig, edit, onPlay, disabled }: Props) {
  const [selected, setSelected] = useState<PerformanceId>(performances[0].id);
  const sequence = readSequence(rig);
  const duration = sequence.reduce((total, id) => total + byId.get(id)!.duration, 0);
  const full = sequence.length >= maxSteps;

  function replace(next: PerformanceId[]) {
    edit(() => { rig.character_overrides.performance_sequence = next; });
  }

  function move(index: number, target: number) {
    const next = [...sequence];
    [next[index], next[target]] = [next[target], next[index]];
    replace(next);
  }

  return <details className="performance-sequence">
    <summary>动作编排<small aria-live="polite">{sequence.length}/{maxSteps} · {duration.toFixed(1)} 秒</small></summary>
    <fieldset disabled={disabled}>
      <div className="sequence-add">
        <select aria-label="选择编排动作" value={selected} disabled={full}
          onChange={event => setSelected(event.target.value as PerformanceId)}>
          {performances.map(({ id, label, duration }) =>
            <option key={id} value={id}>{label} · {duration.toFixed(1)} 秒</option>)}
        </select>
        <button disabled={full} onClick={() => replace([...sequence, selected])}>添加</button>
      </div>
      {sequence.length > 0 && <>
        <ol aria-label="动作顺序">
          {sequence.map((id, index) => {
            const { label } = byId.get(id)!;
            const name = `第 ${index + 1} 个动作「${label}」`;
            return <li key={index}>
              <button className="sequence-preview" aria-label={`预览${name}`} title={`预览${name}`} onClick={() => onPlay([id])}>
                <span aria-hidden="true">▶</span> {label}
              </button>
              <button aria-label={`上移${name}`} title="上移" disabled={index === 0}
                onClick={() => move(index, index - 1)}>↑</button>
              <button aria-label={`下移${name}`} title="下移" disabled={index === sequence.length - 1}
                onClick={() => move(index, index + 1)}>↓</button>
              <button aria-label={`移除${name}`} title="移除"
                onClick={() => replace(sequence.filter((_, i) => i !== index))}>×</button>
            </li>;
          })}
        </ol>
        <button className="sequence-play" onClick={() => onPlay([...sequence])}>播放编排</button>
      </>}
    </fieldset>
  </details>;
}
