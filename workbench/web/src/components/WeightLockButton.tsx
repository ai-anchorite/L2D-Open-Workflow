import type {Mesh} from "../engine/types";
import { useI18n } from "../i18n";

type Props = {
  mesh?: Mesh;
  boneId: string;
  disabled?: boolean;
  change: (mutate: (mesh: Mesh) => void) => void;
};

export function WeightLockButton({mesh,boneId,disabled,change}:Props) {
  const { t } = useI18n();
  const allowed=mesh?.deform_mode==="lbs" && mesh.bone_ids.includes(boneId);
  const locked=!!mesh?.locked_bones?.includes(boneId);
  return <button disabled={disabled || !allowed} aria-pressed={locked}
    title={allowed
      ? t(`${boneId} · Protect this bone's weights on the current part while painting other bones`,
          `${boneId} · 在当前部件上保护这根骨骼的权重，其他骨骼可继续涂刷`)
      : t("Select a bone bound to the current mesh first", "请先选中已绑定到当前网格的骨骼")}
    onClick={()=>change(current=>{
      const ids=new Set(current.locked_bones);
      if(locked) ids.delete(boneId); else ids.add(boneId);
      if(ids.size) current.locked_bones=[...ids];
      else delete current.locked_bones;
    })}>{locked ? t("Unlock Weights", "解锁权重") : t("Lock Weights", "锁定权重")}</button>;
}
