import { useEffect, useRef } from "react";
import { activeOption, resolveActiveParts } from "../engine/skinning";
import type { MeshRig, SlotGroup, SlotOption } from "../engine/types";
import { useI18n } from "../i18n";

function thumbnail(rig: MeshRig, group: SlotGroup, option: SlotOption) {
  if (option.thumb) return option.thumb;
  for (const ov of Object.values(option.parts)) if (ov.file) return ov.file;
  const id = Object.keys(option.parts)[0] ?? group.options.flatMap(o => Object.keys(o.parts))[0];
  return rig.parts.find(p => p.id === id)?.file;
}

type Props = {
  rig: MeshRig; taskDir: string; close: () => void;
  selectPart: (id: string) => void; selectSlot: (group: string, option: string) => void;
};

export function PartsGalleryModal({rig, taskDir, close, selectPart, selectSlot}: Props) {
  const { t, sample } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  const parts = resolveActiveParts(rig).filter(p => p.visible).sort((a,b) => a.z_index - b.z_index);
  function preview(file?: string) {
    const url = file && "/files/" + encodeURIComponent(taskDir) + "/export/" + file.split("/").map(encodeURIComponent).join("/");
    return <span className="gallery-preview">{url && <img src={url} alt=""/>}</span>;
  }
  return <dialog ref={dialog} className="parts-gallery" aria-labelledby="parts-gallery-title"
    onCancel={e => { e.preventDefault(); close(); }}>
    <header><h2 id="parts-gallery-title">{t("Parts Gallery", "精细拆件图鉴")}</h2><button autoFocus onClick={close}>{t("Close", "关闭")}</button></header>
    <div className="gallery-scroll"><h3>{t(`Active Parts · ${parts.length}`, `当前生效拆件 · ${parts.length}`)}</h3>
      <div className="gallery-grid">{parts.map(p => <button key={p.id} onClick={() => { selectPart(p.id); close(); }}>
        {preview(p.file)}<strong>{p.id}</strong><small>{p.bounds[2]} × {p.bounds[3]} · Z {p.z_index}</small>
      </button>)}</div>
      {rig.slot_groups?.map(group => <section key={group.id}><h3>{sample(group.label)}</h3>
        <div className="gallery-grid">{group.options.map(o => <button key={o.id}
          aria-pressed={activeOption(rig, group)?.id === o.id} onClick={() => selectSlot(group.id, o.id)}>
          {preview(thumbnail(rig,group,o))}<strong>{sample(o.label)}</strong></button>)}</div>
      </section>)}</div>
  </dialog>;
}
