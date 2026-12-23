import { useEffect, useState } from "react";
import { scanDeformation, type AuditRow, type Inspection } from "../engine/deformationAudit";
import type { MeshRig } from "../engine/types";
import { resolveActiveParts } from "../engine/skinning";
import { localizeAuditLabel, useI18n } from "../i18n";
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
  const { locale, t, engineText } = useI18n();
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
    <h2>{t("Deformation Audit", "变形检查")}<button onClick={close}>{t("Back to Tuning", "返回调校")}</button></h2>
    <div className="tune-scroll">
      <label className="check"><input type="checkbox" checked={rig.character_overrides?.prevent_folds !== false}
        onChange={e=>enable(e.target.checked)}/>{t("Runtime Anti-Fold", "运行时防翻面")}</label>
      <small>{t(`Sampling at 60 fps across ${active.length} visible skinned part(s). Compares identical poses without modifying weights.`,
        `每秒采样 60 帧，检查 ${active.length} 个可见蒙皮部件。对照使用同一姿势，不改动权重。`)}</small>
      {failure ? <p role="alert">{engineText(failure)}</p> : !active.length ? <p>{t("No skinned parts available to audit.", "没有可检查的蒙皮部件。")}</p> :
        !rows.length ? <p>{t(`Scanning ${Math.round(progress*100)}%`, `正在扫描 ${Math.round(progress*100)}%`)}<progress value={progress}/></p> : <>
        <div className="audit-results">
          <small>{t(`${sum("frames")} frames`, `共 ${sum("frames")} 帧`)}</small><small>{t("Raw", "原始")}</small><small>{t("Fixed", "修正后")}</small>
          <span>{t("Flipped", "翻面帧")}</span><b>{sum("before")}</b><b>{sum("after")}</b>
          <span>{t("Squashed", "挤压帧")}</span><b>{sum("compressed")}</b><b>{sum("remaining")}</b>
        </div>
        {!!sum("invalid") && <p role="alert">{t("Degenerate triangles or invalid coordinates detected; inspect mesh.", "存在退化三角形或无效坐标，请复核网格。")}</p>}
        {inspection && selected && <div className="audit-compare">
          <strong>{localizeAuditLabel(selected.label, locale)} · {selected.seconds.toFixed(2)}{t("s", " 秒")}</strong>
          <small>{selected.partId} · {t("Triangle", "三角形")} {selected.triangle+1}</small>
          <div className="tools">
            <button aria-pressed={!inspection.corrected} onClick={()=>inspect({...inspection,corrected:false,gaps:undefined})}>{t("Raw", "原始")}</button>
            <button aria-pressed={inspection.corrected} onClick={()=>inspect({...inspection,corrected:true,gaps:undefined})}>{t("Corrected", "修正后")}</button>
            <button onClick={()=>inspect()}>{t("Exit Focus", "退出定位")}</button>
          </div>
          <label className="check"><input type="checkbox" checked={inspection.highlight}
            onChange={e=>inspect({...inspection,highlight:e.target.checked})}/>{t("Highlight Triangle", "标记三角形")}</label>
          <button aria-pressed={!!inspection.gaps} onClick={()=>inspection.gaps ?
            inspect({...inspection,gaps:undefined}) : checkGaps(inspection)}>
            {inspection.gaps ? t("Hide Gap Markers", "隐藏缺口标记") : t("Check Alpha Gaps", "检查透明缺口")}
          </button>
          {inspection.gaps && <small role="status">{t(
            `Found ${inspection.gaps.length} newly enclosed transparent gap(s) in this framing. Yellow boxes may be seams or natural openings.`,
            `本次取景发现 ${inspection.gaps.length} 处新增封闭透明区。黄框内可能有漏底，也可能是自然留空。`
          )}</small>}
        </div>}
        <h3>{t("Locate by Motion", "按动作定位")}</h3>
        <small>{t("Click a motion to jump to its smallest triangle-area frame. Right shows flipped frame count; orange dot indicates compression.",
          "点选动作定位最小面积比例帧。右侧为翻面帧数，橙点表示存在挤压。")}</small>
        <div className="audit-rows">{rows.map(row=>{
          const worst = row.worst;
          return <button key={row.label} disabled={!worst} aria-pressed={!!worst && selected === worst}
            title={row.parts.join(locale === "zh-CN" ? "、" : ", ") || t("No flips or severe compression detected", "未检测到翻面或严重挤压")}
            onClick={()=>worst && inspect({sample:worst,corrected:false,highlight:true})}>
            <span>{localizeAuditLabel(row.label, locale)}{!!row.compressed && <i aria-label={t("Compressed", "挤压")}> ●</i>}</span>
            <span>{row.before} → {row.after}</span>
          </button>;
        })}</div>
        <small>{t("Flips indicate inverted or collapsed triangles; compression indicates area under 10% of rest. A frame may count in both. Check alpha seams, occlusion, and shader curvature visually.",
          "翻面指三角形方向反转或压平，挤压指面积不足原来的 10%。同一帧可能同时计入两类。透明区、遮挡和着色器内的弯曲需另看画面。")}</small>
      </>}
    </div>
  </aside>;
}
