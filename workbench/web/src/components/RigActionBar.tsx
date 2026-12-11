import { useState } from "react";
import type { RigClip } from "../engine/rigTypes";

export interface Sequence { names: string[]; index: number }
interface Props {
  clips: Record<string, RigClip>; clip: RigClip; time: number; animate: boolean; busy: boolean;
  queue: string[]; sequence: Sequence | null; loop: boolean; autoIdle: boolean; duration: number;
  switchClip(name: string): void; create(): void; setQueue(names: string[]): void;
  start(names: string[], index: number): void; stop(): void; setLoop(value: boolean): void;
  setAutoIdle(value: boolean): void; setDuration(value: number): void;
}

export function RigActionBar(p: Props) {
  const [expanded, setExpanded] = useState(false);
  const names = Object.keys(p.clips);
  const order = p.queue.length ? p.queue : names;
  const run = p.sequence;
  return <section className="rig-action-bar" aria-label="动作切换区" inert={p.busy}>
    <div className="rig-action-row"><strong>动作切换</strong>
      <div className="rig-clip-pills">{names.map((name, i) => {
        const clip = p.clips[name], selected = name === p.clip.name;
        return <span key={name}><button className="rig-pill" aria-label={`切换动作 ${name}`} aria-pressed={selected}
          onClick={() => p.switchClip(name)}>{i < 9 && <kbd>{i + 1}</kbd>} {name} <small>{Number(clip.duration.toFixed(2))}s{clip.loop ? " ↻" : ""}</small>
          {selected && <i style={{ width: (100 * p.time / clip.duration) + "%" }}/>}</button>
          {expanded && <button aria-label={`将 ${name} 加入队列`} onClick={() => p.setQueue([...p.queue, name])}>＋</button>}
        </span>;
      })}<button onClick={p.create}>＋ 新建</button></div>
      <button aria-pressed={!!run} disabled={!p.animate || !order.length} onClick={() => run ? p.stop() : p.start(order, 0)}>
        {run ? `■ 连播 ${run.index + 1}/${run.names.length}` : "▶ 全部连播"}</button>
      <button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{p.queue.length ? `队列 (${p.queue.length})` : "队列"}</button>
      <label><input type="checkbox" checked={p.autoIdle} onChange={e => p.setAutoIdle(e.target.checked)}/>播完回待机</label>
      <label>过渡 <select aria-label="动作切换过渡" value={p.duration} onChange={e => p.setDuration(+e.target.value)}>
        {[0, .12, .25].map(n => <option key={n} value={n}>{n === 0 ? "0s 瞬切" : `${n}s`}</option>)}</select></label>
    </div>
    {expanded && <div className="rig-action-row rig-queue-row" aria-label="连播队列" role="group"><strong>连播队列</strong>
      <div className="rig-clip-pills">{(run && !p.queue.length ? run.names : p.queue).length === 0
        ? <small className="rig-queue-hint">点击上方动作右侧「＋」或「全部加入」编排连播顺序（如 idle → attack → hit）</small>
        : (run && !p.queue.length ? run.names : p.queue).map((name, i) =>
          <span key={i}><button disabled={!p.animate} aria-pressed={run?.index === i}
            onClick={() => p.start(order, i)}>{i + 1} {name}</button>
            {!!p.queue.length && <button aria-label={`移除第 ${i + 1} 步`} onClick={() => p.setQueue(p.queue.filter((_, j) => i !== j))}>×</button>}</span>)}</div>
      <button onClick={() => p.setQueue([...p.queue, ...names])}>全部加入</button>
      <button disabled={!p.queue.length} onClick={() => p.setQueue([])}>清空</button>
      <label><input type="checkbox" checked={p.loop} onChange={e => p.setLoop(e.target.checked)}/>循环</label>
      <button disabled={!p.animate || (!run && !p.queue.length)} onClick={() => run ? p.stop() : p.start(p.queue, 0)}>
        {run ? "■ 停止" : "▶ 播队列"}</button></div>}
  </section>;
}
