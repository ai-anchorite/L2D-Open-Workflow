import { useEffect, useRef, useState } from "react";
import {
  api,
  type ExtractionJobInfo,
  type PortraitBlueprint,
  type PortraitBlueprintPart,
  type RigBlueprint,
  type TaskSetup,
} from "../api/client";
import type { CutsceneConfig } from "../engine/cutsceneTypes";
import type { Asset } from "../engine/types";
import { useI18n } from "../i18n";
import { AiSplitPanel } from "./AiSplitPanel";
import "./AssetWizardModal.css";

type Recipe = "recipe_a" | "recipe_b" | "recipe_c";

const PORTRAIT_ROLE_OPTIONS = [
  "back_hair",
  "body_torso",
  "apron_front",
  "arm_R",
  "arm_L",
  "earring_R",
  "earring_L",
  "face_base",
  "eye_R_sclera",
  "eye_L_sclera",
  "eye_R_iris",
  "eye_L_iris",
  "eye_R_lashes",
  "eye_L_lashes",
  "mouth",
  "brow_R",
  "brow_L",
  "hair_side_R",
  "hair_side_L",
  "hair_bangs",
];

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error || new Error("Failed to read file"));
    reader.readAsDataURL(file);
  });
}

function defaultRoleProps(id: string): Partial<PortraitBlueprintPart> {
  const headParts = new Set([
    "face_base", "eye_R_sclera", "eye_L_sclera", "eye_R_iris", "eye_L_iris",
    "eye_R_lashes", "eye_L_lashes", "mouth", "brow_R", "brow_L",
    "hair_side_R", "hair_side_L", "hair_bangs", "earring_R", "earring_L",
  ]);
  const flexParts = new Set(["back_hair", "body_torso", "apron_front", "hair_side_R", "hair_side_L", "hair_bangs", "earring_R", "earring_L"]);
  const group = id.includes("hair") ? "hair"
    : id === "face_base" ? "head"
    : id.startsWith("eye_") || id.startsWith("brow_") || id === "mouth" ? "face"
    : id.startsWith("earring_") ? "accessory"
    : "body";
  const patch: Partial<PortraitBlueprintPart> = {
    group,
    parent: headParts.has(id) ? "head" : "body",
    mesh: flexParts.has(id) ? [8, 12] : [1, 1],
    clip_children: id.endsWith("_sclera") || undefined,
    clip_to: id.endsWith("_iris") ? id.replace("_iris", "_sclera") : undefined,
    pivot_mode: id === "mouth" ? "upper_lip" : undefined,
  };
  return patch;
}

interface Props {
  /** If provided, opens directly in Step 2 (Layer Mapper & Build) for this asset. */
  editAsset?: Asset | null;
  close: () => void;
  notify: (msg: string) => void;
  refresh: () => Promise<void>;
  onOpenAsset: (asset: Asset) => void;
}

export function AssetWizardModal({ editAsset, close, notify, refresh, onOpenAsset }: Props) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);

  // Step 1 state (Create)
  const [recipe, setRecipe] = useState<Recipe>("recipe_a");
  const [title, setTitle] = useState("");
  const [assetSlug, setAssetSlug] = useState("");
  const [psdFile, setPsdFile] = useState<File | null>(null);
  const [masterFile, setMasterFile] = useState<File | null>(null);
  const [layerFiles, setLayerFiles] = useState<File[]>([]);
  const [dragSlot, setDragSlot] = useState<"" | "psd" | "layers" | "master">("");

  // Step 2 state (Map & Build)
  const [setup, setSetup] = useState<TaskSetup | null>(null);
  const [currentAsset, setCurrentAsset] = useState<Asset | null>(editAsset ?? null);
  const [portraitBp, setPortraitBp] = useState<PortraitBlueprint | null>(null);
  const [rigBp, setRigBp] = useState<RigBlueprint | null>(null);
  const [sceneCfg, setSceneCfg] = useState<CutsceneConfig | null>(null);
  const [previewMode, setPreviewMode] = useState<"layers" | "master">("layers");
  const [checker, setChecker] = useState(true);

  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [stamp, setStamp] = useState(0);
  const [aiJob, setAiJob] = useState<ExtractionJobInfo | null>(null);
  const jobBusy = aiJob?.status === "queued" || aiJob?.status === "running";

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  function hydrateSetup(next: TaskSetup) {
    setSetup(next);
    const active = next.blueprint ?? next.suggested_blueprint;
    if (next.recipe === "recipe_a") {
      setPortraitBp(structuredClone(active as PortraitBlueprint));
      setRigBp(null);
      setSceneCfg(null);
    } else if (next.recipe === "recipe_b") {
      setRigBp(structuredClone(active as RigBlueprint));
      setPortraitBp(null);
      setSceneCfg(null);
    } else {
      setSceneCfg(structuredClone(active as CutsceneConfig));
      setPortraitBp(null);
      setRigBp(null);
    }
    setStamp(Date.now());
  }

  useEffect(() => {
    if (!editAsset) return;
    let cancelled = false;
    setBusy(t("Loading layers…", "正在读取图层…"));
    api.getTaskSetup(editAsset.id)
      .then(s => { if (!cancelled) hydrateSetup(s); })
      .catch(e => { if (!cancelled) setError(String(e)); })
      .finally(() => { if (!cancelled) setBusy(""); });
    return () => { cancelled = true; };
  }, [editAsset]); // eslint-disable-line react-hooks/exhaustive-deps

  async function handleCreate() {
    if (!psdFile && !masterFile && layerFiles.length === 0) {
      setError(t("Drop or select a layered PSD, layer PNGs, or a master image first.", "请先拖入或选择分层 PSD、部件 PNG 或母图。"));
      return;
    }
    setError("");
    setBusy(t("Creating asset and extracting layers…", "正在创建资产并解析图层…"));
    try {
      const fallbackName = psdFile?.name || masterFile?.name || layerFiles[0]?.name || "asset";
      const cleanTitle = title.trim() || fallbackName.replace(/\.[^.]+$/, "");
      const payload = {
        recipe,
        title: cleanTitle,
        asset_id: assetSlug.trim() || undefined,
        psd_b64: psdFile ? await fileToBase64(psdFile) : undefined,
        master_b64: masterFile ? await fileToBase64(masterFile) : undefined,
        master_filename: masterFile?.name || fallbackName,
        layers: layerFiles.length
          ? await Promise.all(layerFiles.map(async f => ({ filename: f.name, data_b64: await fileToBase64(f) })))
          : undefined,
      };
      const res = await api.createTask(payload);
      await refresh();
      setCurrentAsset(res.asset);
      hydrateSetup(res.setup);
      notify(t(`Created "${cleanTitle}" (${res.setup.layers.length} layers)`, `已创建「${cleanTitle}」（${res.setup.layers.length} 个图层）`));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy("");
    }
  }

  async function handleAddLayers(files: FileList | null, mode: "layers" | "psd") {
    if (!setup || !files || !files.length) return;
    setError("");
    setBusy(mode === "psd" ? t("Extracting PSD layers…", "正在解析 PSD 图层…") : t("Uploading layers…", "正在上传图层…"));
    try {
      const payload = mode === "psd"
        ? { psd_b64: await fileToBase64(files[0]), replace: true }
        : {
          layers: await Promise.all(Array.from(files).map(async f => ({ filename: f.name, data_b64: await fileToBase64(f) }))),
          replace: false,
        };
      const res = await api.uploadTaskLayers(setup.id, payload);
      setCurrentAsset(res.asset);
      // Use fresh suggested mapping so newly uploaded layers appear immediately.
      hydrateSetup({ ...res.setup, blueprint: null });
      await refresh();
      notify(t(`Updated layers (${res.setup.layers.length} total)`, `图层已更新（共 ${res.setup.layers.length} 层）`));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy("");
    }
  }

  async function handleRemoveLayerFile(filename: string) {
    if (!setup) return;
    setError("");
    setBusy(t("Removing layer…", "正在移除图层…"));
    try {
      const res = await api.deleteTaskLayer(setup.id, filename);
      hydrateSetup({ ...res.setup, blueprint: null });
      await refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy("");
    }
  }

  async function handleRetryPart(partId: string) {
    if (!setup || jobBusy) return;
    setError("");
    try {
      const res = await api.startExtraction(setup.id, {
        backend: "gemini",
        only_parts: [partId],
      });
      setAiJob(res.job);
    } catch (e) {
      setError(String(e));
    }
  }

  async function handleBuild(openAfter: boolean) {
    if (!setup) return;
    setError("");
    setBusy(t("Building workbench rig and meshes…", "正在构建工作台骨骼与网格…"));
    try {
      let blueprint: PortraitBlueprint | RigBlueprint | CutsceneConfig | undefined;
      if (setup.recipe === "recipe_a" && portraitBp) {
        blueprint = {
          ...portraitBp,
          parts: portraitBp.parts.map((p, idx) => ({ ...p, z_index: idx + 1 })),
        };
      } else if (setup.recipe === "recipe_b" && rigBp) {
        blueprint = {
          ...rigBp,
          parts: rigBp.parts.map((p, idx) => ({ ...p, z_index: idx })),
        };
      } else if (setup.recipe === "recipe_c" && sceneCfg) {
        blueprint = sceneCfg;
      }
      const res = await api.buildTask(setup.id, blueprint);
      await refresh();
      setCurrentAsset(res.asset);
      hydrateSetup(res.setup);
      notify(t("Asset built and ready!", "资产构建完成，可立即编辑！"));
      if (openAfter) {
        close();
        onOpenAsset(res.asset);
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy("");
    }
  }

  function moveItem<T>(list: T[], i: number, dir: -1 | 1): T[] {
    const j = i + dir;
    if (j < 0 || j >= list.length) return list;
    const next = list.slice();
    [next[i], next[j]] = [next[j], next[i]];
    return next;
  }

  const layerUrlByName = new Map((setup?.layers ?? []).map(l => [l.file, `${l.url}?v=${stamp}`]));

  return (
    <dialog
      ref={dialog}
      className="wizard-dialog"
      aria-labelledby="wizard-title"
      onCancel={e => { if (busy) e.preventDefault(); else close(); }}
    >
      <header className="wizard-header">
        <h2 id="wizard-title">
          {setup
            ? t(`Layers & Build · ${setup.title}`, `图层与构建 · ${setup.title}`)
            : t("New Asset", "新建资产")}
        </h2>
        <span className="wizard-sub">
          {setup
            ? `${setup.canvas[0]} × ${setup.canvas[1]} · ${setup.layers.length} ${t("layers", "图层")}`
            : t("Import a layered PSD, transparent PNGs, or a master image", "导入分层 PSD、透明部件 PNG 或单张母图")}
        </span>
        <button disabled={!!busy} onClick={close}>{t("Close", "关闭")}</button>
      </header>

      <div className="wizard-body">
        {!setup ? (
          <>
            <div className="recipe-grid" role="group" aria-label={t("Asset type", "资产类型")}>
              {([
                ["recipe_a", t("Portrait (Recipe A)", "对白立绘 (Recipe A)"), t("Live2D-style character with head turns, facial expressions, blinking, lip sync, and hair/cloth physics.", "支持转头、面部变形、眨眼、口型与发丝物理的可动立绘角色。")],
                ["recipe_b", t("Skeletal Rig (Recipe B)", "动作骨骼 (Recipe B)"), t("Cutout character with hierarchical bones, keyframes, Godot .tscn export, and spritesheet baking.", "支持层级骨骼、关键帧动画、Godot 导出与透明图集烘焙。")],
                ["recipe_c", t("2.5D Scene (Recipe C)", "过场场景 (Recipe C)"), t("Depth-layered parallax environment with camera motion, star lighting, particles, and MP4/OGV export.", "支持景深图层视差、镜头关键帧、恒星光效与视频导出。")],
              ] as const).map(([key, heading, desc]) => (
                <button
                  key={key}
                  type="button"
                  className="recipe-card"
                  aria-pressed={recipe === key}
                  onClick={() => setRecipe(key)}
                >
                  <strong>{heading}</strong>
                  <small>{desc}</small>
                </button>
              ))}
            </div>

            <div className="wizard-form-row">
              <label>
                {t("Display Title", "资产名称")}
                <input
                  value={title}
                  placeholder={t("e.g. Luna Companion (auto-filled from filename)", "例如：星海少女（留空则自动取文件名）")}
                  onChange={e => setTitle(e.target.value)}
                />
              </label>
              <label>
                {t("Folder ID (optional, ASCII)", "目录标识（可选，英文/数字）")}
                <input
                  value={assetSlug}
                  placeholder={t("auto-generated", "自动生成")}
                  onChange={e => setAssetSlug(e.target.value)}
                />
              </label>
            </div>

            <div className="drop-grid">
              <div
                className={"drop-box" + (dragSlot === "psd" ? " active" : "")}
                onDragOver={e => { e.preventDefault(); setDragSlot("psd"); }}
                onDragLeave={() => setDragSlot("")}
                onDrop={e => {
                  e.preventDefault(); setDragSlot("");
                  const f = Array.from(e.dataTransfer.files).find(x => x.name.toLowerCase().endsWith(".psd"));
                  if (f) { setPsdFile(f); if (!title) setTitle(f.name.replace(/\.psd$/i, "")); }
                }}
              >
                <strong>{t("1. Layered PSD (Recommended)", "1. 分层 PSD（推荐）")}</strong>
                <small>{t("Extracts every visible pixel layer at full canvas coordinates and auto-maps part roles.", "按完整画布坐标自动提取全部可见图层，并智能匹配部件角色。")}</small>
                <input
                  type="file"
                  accept=".psd"
                  onChange={e => {
                    const f = e.target.files?.[0] ?? null;
                    setPsdFile(f);
                    if (f && !title) setTitle(f.name.replace(/\.psd$/i, ""));
                  }}
                />
                {psdFile && <span className="drop-pill">✓ {psdFile.name}</span>}
              </div>

              <div
                className={"drop-box" + (dragSlot === "layers" ? " active" : "")}
                onDragOver={e => { e.preventDefault(); setDragSlot("layers"); }}
                onDragLeave={() => setDragSlot("")}
                onDrop={e => {
                  e.preventDefault(); setDragSlot("");
                  const imgs = Array.from(e.dataTransfer.files).filter(x => /\.(png|webp|jpe?g)$/i.test(x.name));
                  if (imgs.length) setLayerFiles(prev => [...prev, ...imgs]);
                }}
              >
                <strong>{t("2. Multiple Layer PNGs", "2. 多张透明图层 PNG")}</strong>
                <small>{t("Drop or pick pre-split RGBA layers (e.g. face_base.png, hair_bangs.png, eye_L_iris.png).", "拖入或选择已拆好的透明层 PNG（如 face_base.png、hair_bangs.png 等）。")}</small>
                <input
                  type="file"
                  accept="image/png,image/webp,image/jpeg"
                  multiple
                  onChange={e => {
                    const imgs = Array.from(e.target.files ?? []);
                    if (imgs.length) setLayerFiles(imgs);
                  }}
                />
                {layerFiles.length > 0 && (
                  <span className="drop-pill">✓ {t(`${layerFiles.length} layer file(s) selected`, `已选 ${layerFiles.length} 个图层文件`)}</span>
                )}
              </div>

              <div
                className={"drop-box" + (dragSlot === "master" ? " active" : "")}
                onDragOver={e => { e.preventDefault(); setDragSlot("master"); }}
                onDragLeave={() => setDragSlot("")}
                onDrop={e => {
                  e.preventDefault(); setDragSlot("");
                  const f = Array.from(e.dataTransfer.files).find(x => /\.(png|webp|jpe?g)$/i.test(x.name));
                  if (f) { setMasterFile(f); if (!title) setTitle(f.name.replace(/\.[^.]+$/, "")); }
                }}
              >
                <strong>{t("3. Master Artwork (Optional)", "3. 单张母图（可选）")}</strong>
                <small>{t("Optional if uploading a PSD or layers (auto-composited). Upload solo to initialize a task for splitting later.", "若上传 PSD 或图层可留空（自动合成）；也可先传单图建任务后再补图层。")}</small>
                <input
                  type="file"
                  accept="image/png,image/webp,image/jpeg"
                  onChange={e => {
                    const f = e.target.files?.[0] ?? null;
                    setMasterFile(f);
                    if (f && !title) setTitle(f.name.replace(/\.[^.]+$/, ""));
                  }}
                />
                {masterFile && <span className="drop-pill">✓ {masterFile.name}</span>}
              </div>
            </div>
          </>
        ) : (
          <div className="mapper-layout">
            <div className="mapper-preview-col">
              <div className="mapper-toolbar">
                <button aria-pressed={previewMode === "layers"} onClick={() => setPreviewMode("layers")}>{t("Layers Stack", "图层叠放")}</button>
                <button aria-pressed={previewMode === "master"} disabled={!setup.master_url} onClick={() => setPreviewMode("master")}>{t("Master", "母图")}</button>
                <button aria-pressed={checker} onClick={() => setChecker(!checker)}>{t("Checkerboard", "透明棋盘")}</button>
              </div>
              <div className={"mapper-stage" + (checker ? " checker" : "")}>
                <div className="mapper-stack">
                  {previewMode === "master" && setup.master_url ? (
                    <img src={`${setup.master_url}?v=${stamp}`} alt={setup.title} />
                  ) : setup.recipe === "recipe_a" && portraitBp ? (
                    portraitBp.parts.map((p, idx) => {
                      const src = layerUrlByName.get(p.source_file);
                      return src ? <img key={`${p.id}-${idx}`} src={src} alt={p.id} style={{ zIndex: idx + 1 }} /> : null;
                    })
                  ) : setup.recipe === "recipe_b" && rigBp ? (
                    rigBp.parts.map((p, idx) => {
                      const src = layerUrlByName.get(p.source_file);
                      return src ? <img key={`${p.id}-${idx}`} src={src} alt={p.id} style={{ zIndex: idx + 1 }} /> : null;
                    })
                  ) : setup.recipe === "recipe_c" && sceneCfg ? (
                    [...sceneCfg.layers]
                      .filter(l => l.visible !== false)
                      .sort((a, b) => b.z - a.z)
                      .map((l, idx) => {
                        const src = layerUrlByName.get(l.file);
                        return src ? <img key={`${l.file}-${idx}`} src={src} alt={l.label ?? l.file} style={{ zIndex: idx + 1, opacity: l.opacity ?? 1 }} /> : null;
                      })
                  ) : null}
                </div>
              </div>
              {setup.issues.length > 0 && (
                <div className="wizard-issues">
                  {setup.issues.map((msg, i) => <div key={i}>• {msg}</div>)}
                </div>
              )}
            </div>

            <div className="mapper-table-col">
              <AiSplitPanel
                setup={setup}
                defaultOpen={setup.layers.length === 0}
                externalJob={aiJob}
                onJobChange={setAiJob}
                onCompleted={(asset, nextSetup) => {
                  setCurrentAsset(asset);
                  hydrateSetup(nextSetup);
                  void refresh();
                }}
                notify={notify}
              />

              <div className="mapper-toolbar">
                <label className="upload-btn">
                  {t("+ Add Layer PNGs", "+ 添加图层 PNG")}
                  <input type="file" accept="image/png,image/webp,image/jpeg" multiple disabled={!!busy || jobBusy} onChange={e => void handleAddLayers(e.target.files, "layers")} />
                </label>
                <label className="upload-btn">
                  {t("Replace from PSD", "用 PSD 替换图层")}
                  <input type="file" accept=".psd" disabled={!!busy || jobBusy} onChange={e => void handleAddLayers(e.target.files, "psd")} />
                </label>
                <button
                  disabled={!!busy || jobBusy || !setup.layers.length}
                  onClick={() => hydrateSetup({ ...setup, blueprint: null })}
                >
                  {t("Auto-Map Roles", "自动匹配角色")}
                </button>
              </div>

              {setup.layers.length === 0 ? (
                <div className="empty">
                  {t("No layer PNGs yet. Upload transparent PNG layers or import a layered PSD above.", "尚无透明图层。请点击上方上传图层 PNG 或导入分层 PSD。")}
                </div>
              ) : setup.recipe === "recipe_a" && portraitBp ? (
                <>
                  <small>{t("Order is Back → Front (bottom to top). Map standard Live2D roles so auto-rigging binds face, eyes, mouth, and hair physics.", "顺序为从后到前（底到顶）。映射到标准立绘部件 ID 后，构建会自动生成面骨、眼神、口型和发丝物理。")}</small>
                  <div className="mapper-list">
                    {portraitBp.parts.map((part, idx) => {
                      const src = layerUrlByName.get(part.source_file);
                      const isCustomId = !PORTRAIT_ROLE_OPTIONS.includes(part.id);
                      return (
                        <div className="mapper-row" key={`${part.source_file}-${idx}`}>
                          {src ? <img className="mapper-thumb" src={src} alt="" /> : <span className="mapper-thumb" />}
                          <div>
                            <select
                              aria-label={t("Part role", "部件角色")}
                              value={isCustomId ? "__custom__" : part.id}
                              onChange={e => {
                                const val = e.target.value;
                                if (val === "__custom__") return;
                                setPortraitBp(bp => !bp ? bp : {
                                  ...bp,
                                  parts: bp.parts.map((row, i) => i === idx ? { ...row, id: val, ...defaultRoleProps(val) } : row),
                                });
                              }}
                            >
                              {isCustomId && <option value="__custom__">{part.id} ({t("custom", "自定义")})</option>}
                              {PORTRAIT_ROLE_OPTIONS.map(r => <option key={r} value={r}>{r}</option>)}
                            </select>
                            <div className="mapper-file-sub" title={part.source_file}>
                              {part.source_file}{part.variants ? ` · +${Object.keys(part.variants).join(",")}` : ""}
                            </div>
                          </div>
                          <select
                            aria-label={t("Parent anchor", "父级锚点")}
                            value={part.parent}
                            onChange={e => setPortraitBp(bp => !bp ? bp : {
                              ...bp,
                              parts: bp.parts.map((row, i) => i === idx ? { ...row, parent: e.target.value } : row),
                            })}
                          >
                            <option value="body">{t("Body", "身体")}</option>
                            <option value="head">{t("Head", "头部")}</option>
                          </select>
                          <select
                            aria-label={t("Mesh type", "网格类型")}
                            value={part.mesh[0] > 1 || part.mesh[1] > 1 ? "flex" : "rigid"}
                            onChange={e => setPortraitBp(bp => !bp ? bp : {
                              ...bp,
                              parts: bp.parts.map((row, i) => i === idx ? { ...row, mesh: e.target.value === "flex" ? [8, 12] : [1, 1] } : row),
                            })}
                          >
                            <option value="flex">{t("Deform Mesh", "柔性网格")}</option>
                            <option value="rigid">{t("Rigid", "刚性")}</option>
                          </select>
                          <div className="mapper-row-btns">
                            {PORTRAIT_ROLE_OPTIONS.includes(part.id) && (
                              <button
                                title={t(`Re-extract "${part.id}" via Gemini API`, `用 Gemini API 重抽「${part.id}」`)}
                                disabled={!!busy || jobBusy}
                                onClick={() => void handleRetryPart(part.id)}
                              >↻</button>
                            )}
                            <button title={t("Move back", "后移")} disabled={idx === 0} onClick={() => setPortraitBp(bp => !bp ? bp : { ...bp, parts: moveItem(bp.parts, idx, -1) })}>↑</button>
                            <button title={t("Move front", "前移")} disabled={idx === portraitBp.parts.length - 1} onClick={() => setPortraitBp(bp => !bp ? bp : { ...bp, parts: moveItem(bp.parts, idx, 1) })}>↓</button>
                          </div>
                          <button
                            title={t("Remove layer", "删除图层")}
                            disabled={!!busy}
                            onClick={() => void handleRemoveLayerFile(part.source_file)}
                          >×</button>
                        </div>
                      );
                    })}
                  </div>
                </>
              ) : setup.recipe === "recipe_b" && rigBp ? (
                <>
                  <small>{t("Assign each part a bone ID and parent bone. Build auto-detects joint pivots from overlapping pixels.", "为每个部件指定骨骼名和父骨骼，构建会自动从重叠区域定位关节枢轴。")}</small>
                  <div className="mapper-list">
                    {rigBp.parts.map((part, idx) => {
                      const src = layerUrlByName.get(part.source_file);
                      const bone = rigBp.bones.find(b => b.id === part.bone_id);
                      return (
                        <div className="mapper-row rig-row" key={`${part.source_file}-${idx}`}>
                          {src ? <img className="mapper-thumb" src={src} alt="" /> : <span className="mapper-thumb" />}
                          <div>
                            <strong>{part.id}</strong>
                            <div className="mapper-file-sub" title={part.source_file}>{part.source_file}</div>
                          </div>
                          <input
                            aria-label={t("Bone name", "骨骼名")}
                            value={part.bone_id}
                            onChange={e => {
                              const nextBoneId = e.target.value.trim();
                              if (!nextBoneId) return;
                              const oldId = part.bone_id;
                              setRigBp(bp => !bp ? bp : {
                                ...bp,
                                parts: bp.parts.map((r, i) => i === idx ? { ...r, bone_id: nextBoneId } : r),
                                bones: bp.bones.map(b => ({
                                  ...b,
                                  id: b.id === oldId ? nextBoneId : b.id,
                                  parent: b.parent === oldId ? nextBoneId : b.parent,
                                })),
                              });
                            }}
                          />
                          <select
                            aria-label={t("Parent bone", "父骨骼")}
                            value={bone?.parent ?? "Root"}
                            onChange={e => setRigBp(bp => !bp ? bp : {
                              ...bp,
                              bones: bp.bones.map(b => b.id === part.bone_id ? { ...b, parent: e.target.value } : b),
                            })}
                          >
                            {rigBp.bones.filter(b => b.id !== part.bone_id).map(b => (
                              <option key={b.id} value={b.id}>{b.id}</option>
                            ))}
                          </select>
                          <div className="mapper-row-btns">
                            <button title={t("Move back", "后移")} disabled={idx === 0} onClick={() => setRigBp(bp => !bp ? bp : { ...bp, parts: moveItem(bp.parts, idx, -1) })}>↑</button>
                            <button title={t("Move front", "前移")} disabled={idx === rigBp.parts.length - 1} onClick={() => setRigBp(bp => !bp ? bp : { ...bp, parts: moveItem(bp.parts, idx, 1) })}>↓</button>
                            <button title={t("Remove layer", "删除图层")} disabled={!!busy} onClick={() => void handleRemoveLayerFile(part.source_file)}>×</button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </>
              ) : setup.recipe === "recipe_c" && sceneCfg ? (
                <>
                  <small>{t("Higher Z = farther away (background); lower Z = closer to camera (foreground).", "Z 值越大越远（远景），Z 值越小越近（前景）。")}</small>
                  <div className="mapper-list">
                    {sceneCfg.layers.map((layer, idx) => {
                      const src = layerUrlByName.get(layer.file);
                      return (
                        <div className="mapper-row scene-row" key={`${layer.file}-${idx}`}>
                          {src ? <img className="mapper-thumb" src={src} alt="" /> : <span className="mapper-thumb" />}
                          <div>
                            <input
                              aria-label={t("Layer label", "图层名称")}
                              value={layer.label ?? layer.file}
                              onChange={e => setSceneCfg(cfg => !cfg ? cfg : {
                                ...cfg,
                                layers: cfg.layers.map((l, i) => i === idx ? { ...l, label: e.target.value } : l),
                              })}
                            />
                            <div className="mapper-file-sub" title={layer.file}>{layer.file}</div>
                          </div>
                          <input
                            type="number"
                            aria-label={t("Depth Z", "深度 Z")}
                            min={100}
                            max={8000}
                            step={50}
                            value={layer.z}
                            onChange={e => {
                              const z = Math.max(100, Number(e.target.value) || 1000);
                              setSceneCfg(cfg => !cfg ? cfg : {
                                ...cfg,
                                layers: cfg.layers.map((l, i) => i === idx ? { ...l, z } : l),
                              });
                            }}
                          />
                          <input
                            type="number"
                            aria-label={t("Opacity", "透明度")}
                            min={0}
                            max={1}
                            step={0.05}
                            value={layer.opacity ?? 1}
                            onChange={e => {
                              const opacity = Math.min(1, Math.max(0, Number(e.target.value)));
                              setSceneCfg(cfg => !cfg ? cfg : {
                                ...cfg,
                                layers: cfg.layers.map((l, i) => i === idx ? { ...l, opacity } : l),
                              });
                            }}
                          />
                          <div className="mapper-row-btns">
                            <button title={t("Move up", "上移")} disabled={idx === 0} onClick={() => setSceneCfg(cfg => !cfg ? cfg : { ...cfg, layers: moveItem(cfg.layers, idx, -1) })}>↑</button>
                            <button title={t("Move down", "下移")} disabled={idx === sceneCfg.layers.length - 1} onClick={() => setSceneCfg(cfg => !cfg ? cfg : { ...cfg, layers: moveItem(cfg.layers, idx, 1) })}>↓</button>
                            <button title={t("Remove layer", "删除图层")} disabled={!!busy} onClick={() => void handleRemoveLayerFile(layer.file)}>×</button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </>
              ) : null}
            </div>
          </div>
        )}
      </div>

      <footer className="wizard-footer">
        <span className={"wizard-status" + (error ? " warn" : "")} role={error ? "alert" : "status"}>
          {error || busy || (setup
            ? (setup.layers.length
              ? t("Ready to build into an interactive workbench asset.", "图层已就绪，点击构建即可进入工作台编辑。")
              : t("Upload layers to enable building.", "请先上传至少一个图层后再构建。"))
            : t("Supports .psd (auto-extracted) or transparent .png layers.", "支持 .psd 自动拆层或直接上传透明 .png 图层。"))}
        </span>
        {!setup ? (
          <button
            className="primary"
            disabled={!!busy || (!psdFile && !masterFile && layerFiles.length === 0)}
            onClick={() => void handleCreate()}
          >
            {busy ? t("Working…", "处理中…") : t("Create & Map Layers →", "创建并配置图层 →")}
          </button>
        ) : (
          <>
            {currentAsset && (currentAsset.has_mesh_rig || currentAsset.has_rig_project || currentAsset.has_scene_config) && (
              <button disabled={!!busy} onClick={() => { close(); onOpenAsset(currentAsset); }}>
                {t("Open Current Build", "直接打开现有版本")}
              </button>
            )}
            <button
              className="primary"
              disabled={!!busy || !setup.layers.length}
              onClick={() => void handleBuild(true)}
            >
              {busy ? t("Building…", "构建中…") : t("Build & Open Studio →", "一键构建并打开 →")}
            </button>
          </>
        )}
      </footer>
    </dialog>
  );
}
