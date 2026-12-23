import { useState } from "react";
import { performances, readSequence, type PerformanceId } from "../engine/performances";
import type { MeshRig } from "../engine/types";
import type { Edit } from "./OutlineSidebar";
import { PERFORMANCE_LABELS, useI18n } from "../i18n";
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
  const { locale, t } = useI18n();
  const labels = PERFORMANCE_LABELS[locale];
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
    <summary>{t("Action Sequence", "动作编排")}<small aria-live="polite">{sequence.length}/{maxSteps} · {duration.toFixed(1)}{t("s", " 秒")}</small></summary>
    <fieldset disabled={disabled}>
      <div className="sequence-add">
        <select aria-label={t("Select action to add", "选择编排动作")} value={selected} disabled={full}
          onChange={event => setSelected(event.target.value as PerformanceId)}>
          {performances.map(({ id, duration }) =>
            <option key={id} value={id}>{labels[id]} · {duration.toFixed(1)}{t("s", " 秒")}</option>)}
        </select>
        <button disabled={full} onClick={() => replace([...sequence, selected])}>{t("Add", "添加")}</button>
      </div>
      {sequence.length > 0 && <>
        <ol aria-label={t("Action sequence", "动作顺序")}>
          {sequence.map((id, index) => {
            const label = labels[id];
            const name = t(`step ${index + 1} "${label}"`, `第 ${index + 1} 个动作「${label}」`);
            return <li key={index}>
              <button className="sequence-preview" aria-label={t(`Preview ${name}`, `预览${name}`)} title={t(`Preview ${name}`, `预览${name}`)} onClick={() => onPlay([id])}>
                <span aria-hidden="true">▶</span> {label}
              </button>
              <button aria-label={t(`Move up ${name}`, `上移${name}`)} title={t("Move up", "上移")} disabled={index === 0}
                onClick={() => move(index, index - 1)}>↑</button>
              <button aria-label={t(`Move down ${name}`, `下移${name}`)} title={t("Move down", "下移")} disabled={index === sequence.length - 1}
                onClick={() => move(index, index + 1)}>↓</button>
              <button aria-label={t(`Remove ${name}`, `移除${name}`)} title={t("Remove", "移除")}
                onClick={() => replace(sequence.filter((_, i) => i !== index))}>×</button>
            </li>;
          })}
        </ol>
        <button className="sequence-play" onClick={() => onPlay([...sequence])}>{t("Play Sequence", "播放编排")}</button>
      </>}
    </fieldset>
  </details>;
}
