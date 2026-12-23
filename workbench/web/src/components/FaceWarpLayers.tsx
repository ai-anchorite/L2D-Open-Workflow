import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { drivers, driveValue, newWarp, regionBox, regions,
  type Driver, type FaceRig, type Region, type Warp } from "../engine/faceDeformers";
import type { MeshRig, Pose, Vec2 } from "../engine/types";
import { DRIVER_LABELS, REGION_LABELS, useI18n } from "../i18n";
import "./FaceWarpLayers.css";

type Props = {
  rig: MeshRig;
  settings: FaceRig;
  pose: Pose;
  change: (layers: Warp[]) => void;
  preview: (driver: Driver) => void;
};

const limit = 8;
const regionIds = Object.keys(regions) as Region[];
const driversList = Object.keys(drivers) as Driver[];
const width = 184, height = 120;
const clamp = (v: number) => Math.round(Math.max(-.14,Math.min(.14,v))*1000)/1000;
const percent = (n: number) => (n>0 ? "+" : "") + (100*n).toFixed(1) + "%";
const lines = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8]];
function gridPoint(i: number, [dx,dy]: Vec2): Vec2 {
  return [48 + width*(i%3/2+dx), 36 + height*(Math.floor(i/3)/2+dy)];
}

function WarpGrid({points, update}: {points: Vec2[]; update: (points: Vec2[]) => void}) {
  const { t } = useI18n();
  const [selected, select] = useState(4);
  const drag = useRef<{id: number; index: number; start: DOMPoint; offset: Vec2} | null>(null);
  const handles = points.map((p,i) => gridPoint(i,p));
  const [x,y] = points[selected];
  function move(i: number, dx: number, dy: number) {
    const next: Vec2 = [clamp(dx),clamp(dy)];
    if (points[i][0] === next[0] && points[i][1] === next[1]) return;
    update(points.map((p,k) => k === i ? next : p));
  }
  function local(e: PointerEvent<SVGGElement>) {
    const matrix = e.currentTarget.ownerSVGElement?.getScreenCTM();
    return matrix && new DOMPoint(e.clientX,e.clientY).matrixTransform(matrix.inverse());
  }
  function start(e: PointerEvent<SVGGElement>, i: number) {
    const origin = local(e);
    if (!origin || e.button !== 0 || !e.isPrimary || drag.current) return;
    e.preventDefault();
    e.currentTarget.focus({preventScroll:true});
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = {id:e.pointerId,index:i,start:origin,offset:points[i]};
    select(i);
  }
  function slide(e: PointerEvent<SVGGElement>) {
    const held = drag.current;
    if (!held || held.id !== e.pointerId) return;
    const cursor = local(e);
    if (cursor) move(held.index,held.offset[0]+(cursor.x-held.start.x)/width,
      held.offset[1]+(cursor.y-held.start.y)/height);
  }
  function adjust(e: KeyboardEvent<SVGGElement>, i: number) {
    const [a,b] = points[i], step = e.shiftKey ? .02 : .005;
    switch (e.key) {
      case "ArrowLeft": move(i,a-step,b); break;
      case "ArrowRight": move(i,a+step,b); break;
      case "ArrowUp": move(i,a,b-step); break;
      case "ArrowDown": move(i,a,b+step); break;
      case "Home": move(i,0,0); break;
      case "Enter": case " ": select(i); break;
      default: return;
    }
    e.stopPropagation();
    e.preventDefault();
  }
  return <>
    <svg className="warp-grid" viewBox="0 0 280 192" role="group" aria-label={t("3×3 warp grid", "三乘三变形网格")}>
      <path className="warp-rest" d="M48 36H232V156H48Z M48 96H232 M140 36V156"/>
      <path className="warp-axes" d="M7 96H269l-5 -4m5 4l-5 4 M140 5V185l-4 -5m4 5l4 -5"/>
      <g className="warp-axes-text"><text x="260" y="86">X</text><text x="151" y="185">Y</text></g>
      {lines.map((line,i) => <polyline key={i} points={line.map(k => handles[k].join(",")).join(" ")}/>)}
      {handles.map(([px,py],i) => <g key={i} className="warp-handle" transform={`translate(${px} ${py})`}
        tabIndex={0} role="button" aria-label={t(`Warp control point ${i+1}`, `变形控制点 ${i+1}`)} aria-pressed={selected===i}
        onFocus={() => select(i)} onKeyDown={e => adjust(e,i)} onPointerDown={e => start(e,i)}
        onPointerMove={slide} onLostPointerCapture={e => { if (drag.current?.id===e.pointerId) drag.current=null; }}>
        <title>{t(`Point ${i+1} · X ${percent(points[i][0])} · Y ${percent(points[i][1])}. Arrow keys to nudge, Home to reset`,
          `点 ${i+1} · X ${percent(points[i][0])} · Y ${percent(points[i][1])}。方向键微调，Home 归零`)}</title>
        <circle r="15" fill="transparent"/>
        <circle r="10" className="warp-dot"/>
        <text dy=".34em" textAnchor="middle">{i+1}</text>
      </g>)}
    </svg>
    <div className="warp-coords">
      <output>#{selected+1}　X {percent(x)}　Y {percent(y)}</output>
      <button type="button" onClick={() => move(selected,0,0)} disabled={!x && !y}>{t("Reset Point", "单点归零")}</button>
    </div>
  </>;
}

export function FaceWarpLayers({rig, settings, change, pose, preview}: Props) {
  const { locale, t } = useI18n();
  const regionNames = REGION_LABELS[locale];
  const driverNames = DRIVER_LABELS[locale];
  const {layers} = settings;
  const [selected, select] = useState(0);
  const index = Math.min(selected,layers.length-1);
  const layer = layers[index];
  const available = regionIds.filter(id => regionBox(rig,id));
  function add() {
    if (layers.length >= limit || !available.length) return;
    change([...layers,newWarp(available.includes("mouth") ? "mouth" : available[0])]);
    select(layers.length);
  }
  function edit(patch: Partial<Warp>, at = index) {
    change(layers.map((l,i) => i === at ? {...l,...patch} : l));
  }
  function swap(i: number, j: number) {
    const next = layers.slice();
    [next[i],next[j]] = [next[j],next[i]];
    change(next);
    select(index===i ? j : index===j ? i : index);
  }
  function remove(i: number) {
    change(layers.filter((_,k) => k !== i));
    select(Math.max(0,Math.min(layers.length-2, index>i ? index-1 : index)));
  }
  return <section className="warp-layers" aria-label={t("Custom warp layers", "自定义变形层")}>
    <div className="warp-head">
      <strong>{t("Warp Layers", "变形层")} <small>{layers.length}/{limit}</small></strong>
      <button type="button" onClick={add} disabled={layers.length>=limit || !available.length}>{t("Add Warp Layer", "添加变形层")}</button>
    </div>
    {!layer ? <small>{available.length
      ? t("Add a layer and drag the grid handles. Warps can be driven by expressions or head turn.", "添加一层，拖动网格控制点。可用表情或转头幅度驱动变形。")
      : t("No editable face regions found on this portrait.", "当前立绘没有可编辑的面部区域。")}</small> : <>
      <ol aria-label={t("Warp layer order", "变形层顺序")}>
        {layers.map((row,i) => {
          const name = t(`layer ${i+1}`, `第 ${i+1} 层`);
          const label = regionNames[row.region]+" · "+driverNames[row.driver];
          return <li key={i} data-selected={i===index}>
            <input type="checkbox" checked={row.enabled} aria-label={t(`Enable ${name}`, `启用${name}`)}
              title={t(`Enable ${name}`, `启用${name}`)} onChange={e => edit({enabled:e.target.checked},i)}/>
            <button type="button" className="warp-select" aria-label={t(`Select ${name}`, `选择${name}`)}
              title={label} aria-pressed={i===index} onClick={() => select(i)}>{i+1}　{label}</button>
            <button type="button" aria-label={t(`Move up ${name}`, `上移${name}`)} title={t("Move up", "上移")} onClick={() => swap(i,i-1)} disabled={i===0}>↑</button>
            <button type="button" aria-label={t(`Move down ${name}`, `下移${name}`)} title={t("Move down", "下移")} onClick={() => swap(i,i+1)} disabled={i===layers.length-1}>↓</button>
            <button type="button" aria-label={t(`Delete ${name}`, `删除${name}`)} title={t("Delete layer", "删除此层")} onClick={() => remove(i)}>×</button>
          </li>;
        })}
      </ol>
      <div className="warp-fields">
        <label>{t("Region", "变形区域")}<select value={layer.region} onChange={e => edit({region:e.target.value as Region})}>
          {regionIds.map(id => <option key={id} value={id} disabled={!available.includes(id)}>{regionNames[id]}</option>)}
        </select></label>
        <label>{t("Driver", "变形驱动")}<select value={layer.driver} onChange={e => edit({driver:e.target.value as Driver})}>
          {driversList.map(id => <option key={id} value={id}>{driverNames[id]}</option>)}
        </select></label>
      </div>
      <label className="warp-strength">{t("Strength", "强度")}
        <input type="range" aria-label={t("Warp strength", "变形强度")} min={0} max={1} step={.01} value={layer.strength}
          onChange={e => edit({strength:e.target.valueAsNumber})}/>
        <output>{Math.round(layer.strength*100)}%</output>
      </label>
      <div className="warp-head">
        <button type="button" onClick={() => preview(layer.driver)}>{t("Preview Driver", "预览驱动")}</button>
        <small>{t("Drive", "驱动量")} <output>{Math.round(100*driveValue(layer.driver,pose,rig))}%</output></small>
        <button type="button" disabled={!layer.points.some(([x,y])=>x || y)}
          onClick={() => edit({points:newWarp().points})}>{t("Reset Grid", "整层归零")}</button>
      </div>
      {!available.includes(layer.region) ? <small className="warn">{t("Missing matching parts; select another region.", "缺少对应部件，请选择其他区域。")}</small> :
        (!settings.enabled || !layer.enabled) && <small className="warn">{settings.enabled
          ? t("Enable this layer to preview its effect.", "启用当前层后可查看效果。")
          : t("Enable Face Deform to preview its effect.", "启用面部变形后可查看效果。")}</small>}
      <WarpGrid key={index} points={layer.points} update={points => edit({points})}/>
      <small>{t("Drag numbered handles or use arrow keys to nudge (up to ±14% of region bounds).", "拖动编号点，或用方向键微调。每个方向最多偏移区域宽高的 14%。")}</small>
    </>}
  </section>;
}
