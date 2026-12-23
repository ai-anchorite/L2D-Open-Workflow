import { useRef, useState } from "react";
import { api } from "../api/client";
import type { Asset } from "../engine/types";
import { CATEGORIES, STATUSES, useI18n } from "../i18n";
import { AssetWizardModal } from "./AssetWizardModal";

type Props = {
  assets: Asset[]; initialId: string; notify: (s: string) => void;
  open: (a: Asset) => void; update: (a: Asset) => void; refresh: () => Promise<void>;
};

function isBuilt(asset: Asset): boolean {
  if (asset.category === "portrait") return asset.has_mesh_rig || asset.has_rig_json;
  if (asset.category === "rig") return asset.has_rig_project || asset.has_skeleton_spec;
  return asset.has_scene_config;
}

function QaBadge({ asset }: { asset: Asset }) {
  const { t } = useI18n();
  return <span className={'badge ' + (asset.qa_ok === null ? '' : asset.qa_ok ? 'pass' : 'warn')}>
    {asset.qa_ok === null ? t('Pending QA', '待检测') : asset.qa_ok ? t('QA Passed', 'QA 通过') : t('QA Review', 'QA 待复核')}</span>;
}

export function LibraryView(props: Props) {
  const { locale, t, sample } = useI18n();
  const categories = CATEGORIES[locale];
  const statuses = STATUSES[locale];
  const [id, select] = useState(props.initialId);
  const [category, filterCategory] = useState("");
  const [status, filterStatus] = useState("");
  const [query, search] = useState("");
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardAsset, setWizardAsset] = useState<Asset | null>(null);

  const visible = props.assets.filter(a => (!category || category === a.category) && (!status || status === a.status)
    && [a.title, sample(a.title), a.id, a.task_dir, a.notes, ...a.tags].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  const asset = visible.find(a => a.id === id) ?? visible[0];

  function openNewWizard() {
    setWizardAsset(null);
    setWizardOpen(true);
  }
  function openSetupWizard(target: Asset) {
    setWizardAsset(target);
    setWizardOpen(true);
  }

  return <main className="library">
    <div className="lib-head">
      <h1>{t("Asset Library", "资产库")}</h1>
      <small>{t(`${props.assets.length} local assets`, `${props.assets.length} 项本地资产`)}</small>
      <button className="primary" onClick={openNewWizard}>{t("+ New Asset", "+ 新建资产")}</button>
    </div>
    <div className="filters"><input type="search" aria-label={t("Search assets", "搜索资产")} placeholder={t("Search name, tags, or notes…", "搜索名称、标签或备注…")} value={query} onChange={e => search(e.target.value)}/>
      <select aria-label={t("Asset category", "资产类别")} value={category} onChange={e => filterCategory(e.target.value)}><option value="">{t("All Categories", "全部类别")}</option>
        {Object.entries(categories).map(([k,v]) => <option key={k} value={k}>{v}</option>)}</select>
      <select aria-label={t("Asset status", "资产状态")} value={status} onChange={e => filterStatus(e.target.value)}><option value="">{t("All Statuses", "全部状态")}</option>
        {Object.entries(statuses).map(([k,v]) => <option key={k} value={k}>{v}</option>)}</select></div>
    {asset ? <div className="lib-grid"><div className="asset-list">{visible.map(a => <article key={a.id} className={asset.id === a.id ? "chosen" : ""}>
      <button className="asset-card" onClick={() => select(a.id)} aria-pressed={a.id === asset.id}>
        {a.thumb_url && <img alt="" src={a.thumb_url}/>}<span><small>{categories[a.category]}</small><strong>{sample(a.title)}</strong>
        <small>{statuses[a.status] ?? a.status}</small></span></button>
      <div className="card-foot"><QaBadge asset={a}/>
        {isBuilt(a) ? (
          <button onClick={() => props.open(a)}>{a.category === "portrait" ? t("Open Portrait →", "打开立绘 →") : a.category === "cutscene" ? t("Open Cutscene →", "打开过场台 →") : t("Open Rig →", "打开骨骼台 →")}</button>
        ) : (
          <button onClick={() => openSetupWizard(a)}>{t("Layers & Build →", "配置图层并构建 →")}</button>
        )}
      </div>
      </article>)}</div><Inspector key={asset.id} asset={asset} openSetup={() => openSetupWizard(asset)} onDeleted={() => select("")} {...props}/></div> : <div className="empty">{t("No matching assets", "没有符合条件的资产")}</div>}
    {wizardOpen && (
      <AssetWizardModal
        editAsset={wizardAsset}
        close={() => { setWizardOpen(false); setWizardAsset(null); }}
        notify={props.notify}
        refresh={props.refresh}
        onOpenAsset={next => { select(next.id); props.open(next); }}
      />
    )}
  </main>;
}

function Inspector({ asset, notify, refresh, update, openSetup, onDeleted }: Pick<Props,"notify"|"refresh"|"update"> & {
  asset: Asset; openSetup: () => void; onDeleted: () => void;
}) {
  const { locale, t, sample } = useI18n();
  const categories = CATEGORIES[locale];
  const statuses = STATUSES[locale];
  const previews = {
    wash_compare_url: t("Cleanup Compare", "洗图对照"),
    qa_diff_url: t("QA Diff", "QA 差异"),
    qa_layers_url: t("Layer Overview", "分层总览"),
  };
  const displayTitle = sample(asset.title);
  const [title, setTitle] = useState(asset.title), [tags, setTags] = useState(asset.tags.join(locale === "zh-CN" ? "，" : ", "));
  const [status, setStatus] = useState(asset.status), [notes, setNotes] = useState(asset.notes);
  const [tab, setTab] = useState<keyof typeof previews>("wash_compare_url");
  const [busy, setBusy] = useState(""), [stamp, setStamp] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const [nativeSize, setNativeSize] = useState(false);
  const url = asset[tab] && asset[tab] + (stamp ? "?v=" + stamp : "");
  async function run(action: "save" | "qa" | "delete") {
    if (action === "delete") {
      const ok = window.confirm(t(
        `Permanently delete "${displayTitle}" (${asset.task_dir}) and all its local files?`,
        `确定要永久删除「${displayTitle}」（${asset.task_dir}）及其全部本地文件吗？`
      ));
      if (!ok) return;
    }
    setBusy(action);
    try {
      if (action === "save") {
        update(await api.patchLibrary(asset.id, { title: title.trim(), tags: tags.split(/[,，]/).map(t => t.trim()).filter(Boolean), notes, status }));
        notify(t("Asset metadata saved", "资产信息已保存"));
      } else if (action === "delete") {
        await api.deleteTask(asset.id);
        await refresh();
        onDeleted();
        notify(t(`Deleted "${displayTitle}"`, `已删除「${displayTitle}」`));
      } else {
        const report = await api.runQa(asset.id);
        await refresh(); setStamp(Date.now());
        notify(report.ok ? t("QA check passed", "QA 检测通过") : t("QA completed with items to review", "QA 已完成，有待复核项"));
      }
    } catch (e) { notify(t("Action failed · ", "操作失败 · ") + String(e)); } finally { setBusy(""); }
  }
  return <section className="inspector"><div className="section-head"><div><small>{categories[asset.category]}</small><h2>{displayTitle}</h2></div>
    <div className="inspector-actions">
      <button disabled={!!busy} onClick={openSetup}>{t("Layers & Build", "图层与构建")}</button>
      <button disabled={!!busy} onClick={() => run("qa")}>{busy === "qa" ? t("Running QA…", "检测中…") : t("Re-run QA", "重跑 QA")}</button>
      <button className="danger" disabled={!!busy} onClick={() => run("delete")}>{t("Delete", "删除")}</button>
    </div></div>
    <div className="tabs">{(Object.keys(previews) as (keyof typeof previews)[]).map(k => <button key={k} aria-pressed={k===tab} onClick={() => setTab(k)}>{previews[k]}</button>)}</div>
    {url ? <button className="preview" aria-label={t("Zoom preview", "放大预览")} onClick={() => { setNativeSize(false); dialog.current?.showModal(); }}>
      <img src={url} alt={previews[tab]}/><span>{t("Zoom ↗", "放大 ↗")}</span></button> : <div className="empty">{t(`No ${previews[tab]} image`, `暂无${previews[tab]}图`)}</div>}
    <div className="metrics"><QaBadge asset={asset}/><span>{t("Layers", "图层")} <b>{asset.layer_count}</b></span><span>PSNR <b>{asset.psnr_db?.toFixed(2) ?? "—"} dB</b></span></div>
    <h3>{t("Asset Info", "资产信息")}</h3><form onSubmit={e => { e.preventDefault(); void run("save"); }}>
      <div className="fields"><label>{t("Name", "名称")}<input required value={title} onChange={e => setTitle(e.target.value)}/></label>
      <label>{t("Status", "制作状态")}<select value={status} onChange={e => setStatus(e.target.value as Asset["status"])}>
        {Object.entries(statuses).map(([k,v]) => <option key={k} value={k}>{v}</option>)}</select></label></div>
      <label>{t("Tags", "标签")}<input value={tags} placeholder={t("Separate multiple tags with commas", "多个标签用逗号分隔")} onChange={e => setTags(e.target.value)}/></label>
      <label>{t("Notes", "备注")}<textarea rows={2} value={notes} onChange={e => setNotes(e.target.value)}/></label>
      <button className="primary" disabled={!!busy || !title.trim()}>{busy === "save" ? t("Saving…", "保存中…") : t("Save Info", "保存信息")}</button></form>
    <dialog ref={dialog}><div className="section-head"><strong>{displayTitle} · {previews[tab]}</strong>
      <button onClick={() => setNativeSize(!nativeSize)}>{nativeSize ? t("Fit Window", "适配窗口") : t("Native Size", "原始尺寸")}</button><button onClick={() => dialog.current?.close()}>{t("Close", "关闭")}</button></div>
      <div className={'lightbox ' + (nativeSize ? "native" : "")}>{url && <img src={url} alt={previews[tab]}/>}</div></dialog>
    </section>;
}
