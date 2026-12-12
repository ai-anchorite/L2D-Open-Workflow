import { useEffect, useState } from "react";
import { scanDeformation, type AuditRow, type Inspection } from "../engine/deformationAudit";
import type { MeshRig } from "../engine/types";
import { resolveActiveParts } from "../engine/skinning";
import "./DeformationPanel.css";

type Props = {
  rig: MeshRig;
  inspection?: Inspection;
  inspect: (value?: Inspection) => void;
  close: () => void;
  enable: (value: boolean) => void;
  checkGaps: (value: Inspection) => void;
};

export function DeformationPanel({rig, inspection, inspect, close, enable, checkGaps}: Props) {
  const [rows, setRows] = useState<AuditRow[]>([]);
  const [progress, setProgress] = useState(0);
  const [failure, setFailure] = useState("");
  const active = resolveActiveParts(rig).filter(p => p.visible && p.mesh.deform_mode === "lbs");
  useEffect(() => {
    const scan = scanDeformation(rig);
    let frame = requestAnimationFrame(tick);
    function tick() {
      const stop = performance.now() + 8;
      try {
        do {
          const event = scan.next();
          if (event.done) { setRows(event.value); setProgress(1); return; }
          if (performance.now() >= stop) { setProgress(event.value); break; }
        } while (true);
        frame = requestAnimationFrame(tick);
      } catch(e) { setFailure(String(e)); }
    }
    return () => cancelAnimationFrame(frame);
  }, [rig]);
  const sum = (key:"before"|"after"|"compressed"|"remaining"|"frames"|"invalid") =>
    rows.reduce((total,row) => total+row[key],0);
  const selected = inspection?.sample;
  return <aside className="tuning audit">
    <h2>变形检查<button onClick={close}>返回调校</button></h2>
    <div className="tune-scroll">
      <label className="check"><input type="checkbox" checked={rig.character_overrides?.prevent_folds !== false}
        onChange={e=>enable(e.target.checked)}/>运行时防翻面</label>
      <small>每秒采样 60 帧，检查 {active.length} 个可见蒙皮部件。对照使用同一姿势，不改动权重。</small>
      {failure ? <p role="alert">{failure}</p> : !active.length ? <p>没有可检查的蒙皮部件。</p> :
        !rows.length ? <p>正在扫描 {Math.round(progress*100)}%<progress value={progress}/></p> : <>
        <div className="audit-results">
          <small>共 {sum("frames")} 帧</small><small>原始</small><small>修正后</small>
          <span>翻面帧</span><b>{sum("before")}</b><b>{sum("after")}</b>
          <span>挤压帧</span><b>{sum("compressed")}</b><b>{sum("remaining")}</b>
        </div>
        {!!sum("invalid") && <p role="alert">存在退化三角形或无效坐标，请复核网格。</p>}
        {inspection && selected && <div className="audit-compare">
          <strong>{selected.label} · {selected.seconds.toFixed(2)} 秒</strong>
          <small>{selected.partId} · 三角形 {selected.triangle+1}</small>
          <div className="tools">
            <button aria-pressed={!inspection.corrected} onClick={()=>inspect({...inspection,corrected:false,gaps:undefined})}>原始</button>
            <button aria-pressed={inspection.corrected} onClick={()=>inspect({...inspection,corrected:true,gaps:undefined})}>修正后</button>
            <button onClick={()=>inspect()}>退出定位</button>
          </div>
          <label className="check"><input type="checkbox" checked={inspection.highlight}
            onChange={e=>inspect({...inspection,highlight:e.target.checked})}/>标记三角形</label>
          <button aria-pressed={!!inspection.gaps} onClick={()=>inspection.gaps ?
            inspect({...inspection,gaps:undefined}) : checkGaps(inspection)}>
            {inspection.gaps ? "隐藏缺口标记" : "检查透明缺口"}
          </button>
          {inspection.gaps && <small role="status">本次取景发现 {inspection.gaps.length} 处新增封闭透明区。黄框内可能有漏底，也可能是自然留空。</small>}
        </div>}
        <h3>按动作定位</h3>
        <small>点选动作定位最小面积比例帧。右侧为翻面帧数，橙点表示存在挤压。</small>
        <div className="audit-rows">{rows.map(row=>{
          const worst = row.worst;
          return <button key={row.label} disabled={!worst} aria-pressed={!!worst && selected === worst}
            title={row.parts.join("、") || "未检测到翻面或严重挤压"}
            onClick={()=>worst && inspect({sample:worst,corrected:false,highlight:true})}>
            <span>{row.label}{!!row.compressed && <i aria-label="挤压"> ●</i>}</span>
            <span>{row.before} → {row.after}</span>
          </button>;
        })}</div>
        <small>翻面指三角形方向反转或压平，挤压指面积不足原来的 10%。同一帧可能同时计入两类。透明区、遮挡和着色器内的弯曲需另看画面。</small>
      </>}
    </div>
  </aside>;
}
