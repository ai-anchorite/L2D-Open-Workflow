import { useState } from "react";
import { addChildRigBone, deleteCustomRigBone } from "../engine/rigKinematics";
import type { RigBone, RigPart, RigProject } from "../engine/rigTypes";
import type { RigEditorProps } from "./rigEditor";
import { useI18n } from "../i18n";
import "./RigControls.css";

function frontToBack(parts: RigPart[]) {
  return [...parts].sort((a, b) => a.z_index - b.z_index).reverse();
}
function moveLayer(project: RigProject, id: string, direction: number) {
  const sorted = frontToBack(project.parts);
  const index = sorted.findIndex(p => p.id === id);
  const other = sorted[index + direction];
  if (!other || other.locked || sorted[index].locked) return;
  const current = sorted[index];
  // Array order breaks ties at render time, so exchange source slots too.
  const a = project.parts.indexOf(current), b = project.parts.indexOf(other);
  [current.z_index, other.z_index] = [other.z_index, current.z_index];
  [project.parts[a], project.parts[b]] = [other, current];
}

export function RigOutline({ project, bone, mode, edit, selectBone }: RigEditorProps) {
  const { t } = useI18n();
  const [tab, setTab] = useState<"bones" | "parts">("bones");
  const [partId, setPartId] = useState("");
  const parts = frontToBack(project.parts);
  const part = parts.find(p => p.id === partId) ?? parts.find(p => p.bone_id === bone.id) ?? parts[0];
  const children = new Map<string, RigBone[]>();
  for (const item of project.bones) {
    if (!children.has(item.parent)) children.set(item.parent, []);
    children.get(item.parent)!.push(item);
  }
  function nodes(parent: string, depth: number): React.ReactNode {
    return children.get(parent)?.map(item => <div key={item.id}>
      <button type="button" className="rig-tree-node" aria-pressed={bone.id === item.id}
        style={{paddingLeft: 10 + depth * 12}} onClick={() => selectBone(item.id)}>
        <i aria-hidden="true">◇</i><span>{item.id}</span>{item.helper && <small>{t("helper", "辅助")}</small>}
      </button>
      {nodes(item.id, depth + 1)}
    </div>);
  }
  function changePart(id: string, mutate: (p: RigPart) => void) {
    edit(draft => { const target = draft.parts.find(p => p.id === id); if (target) mutate(target); });
  }
  function add() {
    let id = "";
    edit(draft => { id = addChildRigBone(draft, bone.id); });
    if (id) selectBone(id);
  }
  return <aside className="rig-side rig-outline" aria-label={t("Skeleton outline", "骨架大纲")}>
    <h2>{t("Rig Outline", "骨架大纲")}</h2>
    <div className="tabs">
      <button aria-pressed={tab === "bones"} onClick={() => setTab("bones")}>{t("Bones", "骨骼")} · {project.bones.length}</button>
      <button aria-pressed={tab === "parts"} onClick={() => setTab("parts")}>{t("Layers", "图层")} · {parts.length}</button>
    </div>
    {tab === "bones" ? <>
      <div className="rig-side-scroll">{nodes("", 0)}</div>
      {mode === "setup" && <div className="rig-actions">
        <button onClick={add}>{t("+ Child Bone", "＋ 子骨骼")}</button>
        <button disabled={!bone.custom} onClick={() => {
          edit(draft => { deleteCustomRigBone(draft, bone.id); }); selectBone(bone.parent);
        }}>{t("Delete Custom Bone", "删除自定义骨")}</button>
      </div>}
    </> : <>
      <div className="rig-side-scroll">{parts.map(item => <div className="rig-layer-row" key={item.id} data-picked={part?.id === item.id}>
        <button aria-label={(item.visible ? t("Hide ", "隐藏 ") : t("Show ", "显示 ")) + item.id} aria-pressed={item.visible}
          disabled={item.locked} onClick={() => changePart(item.id, p => { p.visible = !p.visible; })}>{item.visible ? t("On", "显") : t("Off", "隐")}</button>
        <button className="rig-layer-name" title={item.id} onClick={() => { setPartId(item.id); selectBone(item.bone_id); }}>{item.id}</button>
        <button aria-label={(item.locked ? t("Unlock ", "解锁 ") : t("Lock ", "锁定 ")) + item.id} aria-pressed={item.locked}
          onClick={() => changePart(item.id, p => { p.locked = !p.locked; })}>{item.locked ? t("Lk", "锁") : t("Op", "开")}</button>
      </div>)}</div>
      {part && <div className="rig-layer-binding"><label>{part.mesh ? t("Primary Bone", "主骨骼") : t("Bound Bone", "绑定骨骼")}<select value={part.bone_id} disabled={part.locked || mode !== "setup"}
        onChange={e => { const id = e.target.value; changePart(part.id, p => { p.bone_id = id; }); selectBone(id); }}>
        {project.bones.map(b => <option key={b.id}>{b.id}</option>)}</select></label>
        {part.mesh && <small>{t("Part has a mesh; changing primary bone does not rewrite vertex weights.", "已有网格，修改主骨不会改写顶点权重。")}</small>}
        <div className="rig-actions"><small>{t("Z-Order", "层级")} {part.z_index}</small>{[-1, 1].map(dir => {
          const target = parts[parts.indexOf(part) + dir];
          return <button key={dir} aria-label={dir < 0 ? t("Bring forward", "提高层级") : t("Send backward", "降低层级")} disabled={part.locked || !target || target.locked}
            onClick={() => edit(draft => moveLayer(draft, part.id, dir))}>{dir < 0 ? "▲" : "▼"}</button>;
        })}</div>
      </div>}
    </>}
  </aside>;
}
