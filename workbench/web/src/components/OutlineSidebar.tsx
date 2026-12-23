import type { Bone, MeshRig } from "../engine/types";
import { activeOverrides, resolveActiveParts, addChildPendulumBone, deleteCustomBone } from "../engine/skinning";
import { useI18n } from "../i18n";

export type Edit = (operation: () => void) => void;
type Props = {
  rig: MeshRig; partId: string; boneId: string; selectPart: (id: string) => void;
  selectBone: (id: string) => void; edit: Edit;
};

export function OutlineSidebar({ rig, partId, boneId, selectPart, selectBone, edit }: Props) {
  const { t } = useI18n();
  const parts = resolveActiveParts(rig).sort((a,b) => b.z_index-a.z_index);
  const base = (id:string) => rig.parts.find(p => p.id === id)!;
  const zOwner = (id:string) => activeOverrides(rig).map(parts => parts[id]).reverse()
    .find(ov => ov?.z_index !== undefined) ?? base(id);
  const bone = rig.bones.find(b => b.id === boneId);
  function tree(parent: string | null, depth: number): React.ReactNode {
    return rig.bones.filter(b => b.parent === parent).map((b: Bone) => <div key={b.id}>
      <button className="tree-node" aria-pressed={boneId === b.id} style={{paddingLeft: 8 + depth * 9}} onClick={() => selectBone(b.id)}>
        <i>◇</i> {b.id}</button>{tree(b.id, depth+1)}</div>);
  }
  return <aside className="outline"><h2>{t("Parts", "部件列表")} <small>{parts.length}</small></h2><div className="part-scroll">
    {parts.map((p,i) => <div key={p.id} className={'part-row ' + (p.id === partId ? 'selected' : '')}>
      <button title={p.visible ? t("Hide part", "隐藏部件") : t("Show part", "显示部件")} aria-label={(p.visible ? t("Hide ", "隐藏 ") : t("Show ", "显示 ")) + p.id} onClick={() => edit(() => { base(p.id).visible = !base(p.id).visible; })}>{p.visible ? "◉" : "○"}</button>
      <button className="part-name" title={p.id} onClick={() => selectPart(p.id)}>{p.id}</button>
      <button title={p.locked ? t("Unlock", "解锁") : t("Lock", "锁定")} aria-label={(p.locked ? t("Unlock ", "解锁 ") : t("Lock ", "锁定 ")) + p.id} onClick={() => edit(() => { base(p.id).locked = !base(p.id).locked; })}>{p.locked ? t("Lk", "锁") : t("Op", "开")}</button>
      {[-1,1].map(d => <button key={d} title={d<0 ? t("Move up", "上移") : t("Move down", "下移")} disabled={p.locked || !parts[i+d] || parts[i+d].locked}
        onClick={() => edit(() => { const other = parts[i+d]; [zOwner(p.id).z_index, zOwner(other.id).z_index] = [other.z_index, p.z_index]; })}>{d<0 ? "↑" : "↓"}</button>)}</div>)}</div>
    <h2>{t("Bone Hierarchy", "骨骼层级")} <small>{rig.bones.length}</small></h2><div className="bone-scroll">{tree(null,0)}</div>
    <div className="bone-actions"><button disabled={!bone} onClick={() => edit(() => selectBone(addChildPendulumBone(rig,boneId).id))}>{t("+ Add Pendulum Bone", "+ 添加摆锤子骨")}</button>
      <button disabled={!bone?.custom} onClick={() => edit(() => { if (deleteCustomBone(rig,boneId)) selectBone(bone?.parent ?? rig.bones[0].id); })}>{t("Delete Custom Bone", "删除自定义骨")}</button></div>
  </aside>;
}
