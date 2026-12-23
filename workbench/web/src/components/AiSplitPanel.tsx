import { useEffect, useRef, useState } from "react";
import {
  api,
  type ComfyProbe,
  type ExtractionJobInfo,
  type ExtractorStatus,
  type TaskSetup,
} from "../api/client";
import type { Asset } from "../engine/types";
import { useI18n } from "../i18n";

interface Props {
  setup: TaskSetup;
  defaultOpen: boolean;
  externalJob: ExtractionJobInfo | null;
  onJobChange: (job: ExtractionJobInfo | null) => void;
  onCompleted: (asset: Asset, setup: TaskSetup) => void;
  notify: (msg: string) => void;
}

export function AiSplitPanel({ setup, defaultOpen, externalJob, onJobChange, onCompleted, notify }: Props) {
  const { t } = useI18n();
  const [open, setOpen] = useState(defaultOpen);
  const [backend, setBackend] = useState<"gemini" | "comfyui">("gemini");
  const [status, setStatus] = useState<ExtractorStatus | null>(null);
  const [probe, setProbe] = useState<ComfyProbe | null>(null);
  const [probing, setProbing] = useState(false);

  // Gemini settings
  const [apiKeyDraft, setApiKeyDraft] = useState("");
  const [model, setModel] = useState("gemini-2.5-flash-image");
  const [preset, setPreset] = useState("starter");
  const [layerCount, setLayerCount] = useState(4);

  // ComfyUI settings
  const [comfyUrl, setComfyUrl] = useState("http://127.0.0.1:8188");
  const [workflow, setWorkflow] = useState<"auto" | "seethrough" | "qwen_layered">("auto");
  const [resolution, setResolution] = useState(1280);
  const [steps, setSteps] = useState(30);
  const [seed, setSeed] = useState(42);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const pollRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    let alive = true;
    api.getExtractorStatus(false).then(res => {
      if (!alive) return;
      setStatus(res);
      setModel(res.settings.gemini_model);
      setComfyUrl(res.settings.comfyui_url);
      if (res.comfyui) setProbe(res.comfyui);
    }).catch(() => {});
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (backend === "comfyui" && !probe && !probing) {
      void handleProbe(comfyUrl);
    }
  }, [backend]); // eslint-disable-line react-hooks/exhaustive-deps

  // Poll active job until terminal state
  useEffect(() => {
    window.clearInterval(pollRef.current);
    if (!externalJob || (externalJob.status !== "queued" && externalJob.status !== "running")) {
      return;
    }
    const jobId = externalJob.id;
    pollRef.current = window.setInterval(async () => {
      try {
        const next = await api.getJob(jobId);
        onJobChange(next);
        if (next.status === "completed") {
          window.clearInterval(pollRef.current);
          if (next.asset && next.setup) {
            onCompleted(next.asset, next.setup);
          }
          notify(t("AI layer extraction finished!", "AI 智能拆层已完成！"));
        } else if (next.status === "failed" || next.status === "cancelled") {
          window.clearInterval(pollRef.current);
          if (next.error) setError(next.error);
        }
      } catch (e) {
        window.clearInterval(pollRef.current);
        setError(String(e));
      }
    }, 900);
    return () => window.clearInterval(pollRef.current);
  }, [externalJob?.id, externalJob?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  async function handleProbe(targetUrl?: string) {
    setProbing(true);
    setError("");
    try {
      const p = await api.probeComfyui(targetUrl ?? comfyUrl);
      setProbe(p);
    } catch (e) {
      setError(String(e));
    } finally {
      setProbing(false);
    }
  }

  async function saveKey(clear = false) {
    setSaving(true);
    setError("");
    try {
      const res = await api.saveExtractorSettings({
        gemini_api_key: clear ? "" : apiKeyDraft.trim(),
        gemini_model: model,
      });
      setStatus(s => s ? { ...s, settings: res.settings } : s);
      setApiKeyDraft("");
      notify(clear ? t("API key cleared", "已清除 API 密钥") : t("Gemini API key saved locally", "Gemini API 密钥已保存在本地"));
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }

  async function saveComfyUrl() {
    setSaving(true);
    setError("");
    try {
      const res = await api.saveExtractorSettings({ comfyui_url: comfyUrl });
      setStatus(s => s ? { ...s, settings: res.settings } : s);
      await handleProbe(res.settings.comfyui_url);
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }

  async function startSplit() {
    setError("");
    try {
      if (backend === "gemini") {
        const res = await api.startExtraction(setup.id, {
          backend: "gemini",
          api_key: apiKeyDraft.trim() || undefined,
          model,
          preset,
          layer_count: layerCount,
        });
        onJobChange(res.job);
      } else {
        const res = await api.startExtraction(setup.id, {
          backend: "comfyui",
          comfyui_url: comfyUrl,
          workflow,
          layer_count: layerCount,
          resolution,
          steps,
          seed,
        });
        onJobChange(res.job);
      }
    } catch (e) {
      setError(String(e));
    }
  }

  async function cancelSplit() {
    if (!externalJob) return;
    try {
      const res = await api.cancelJob(externalJob.id);
      onJobChange(res.job);
    } catch (e) {
      setError(String(e));
    }
  }

  const running = externalJob?.status === "queued" || externalJob?.status === "running";
  const settings = status?.settings;

  return (
    <details className="ai-split-panel" open={open} onToggle={e => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary>
        <strong>{t("✨ AI Auto-Split (Single Image → Layers)", "✨ AI 智能拆层（单图 → 透明图层）")}</strong>
        <small>{running ? `${Math.round((externalJob?.progress ?? 0) * 100)}%` : t("Nano Banana API · Local ComfyUI", "Nano Banana API · 本地 ComfyUI")}</small>
      </summary>

      <div className="ai-split-body">
        <div className="ai-backend-tabs" role="tablist">
          <button type="button" aria-pressed={backend === "gemini"} disabled={running} onClick={() => setBackend("gemini")}>
            {t("Nano Banana / Gemini API (BYOK)", "Nano Banana / Gemini API")}
          </button>
          <button type="button" aria-pressed={backend === "comfyui"} disabled={running} onClick={() => setBackend("comfyui")}>
            {t("Local ComfyUI (See-through / Qwen)", "本地 ComfyUI（See-through / Qwen）")}
          </button>
        </div>

        {backend === "gemini" ? (
          <div className="ai-fields">
            <div className="ai-key-row">
              <label>
                {t("Gemini API Key", "Gemini API 密钥")}
                <input
                  type="password"
                  disabled={running || saving}
                  value={apiKeyDraft}
                  placeholder={settings?.has_gemini_key
                    ? t(`Saved (${settings.gemini_key_hint}) — paste to replace`, `已保存（${settings.gemini_key_hint}）— 粘贴新密钥可覆盖`)
                    : t("Paste AIza… key (stored locally in library/settings.json)", "粘贴 AIza… 密钥（仅保存在本地）")}
                  onChange={e => setApiKeyDraft(e.target.value)}
                />
              </label>
              <button type="button" disabled={running || saving || !apiKeyDraft.trim()} onClick={() => void saveKey(false)}>
                {t("Save Key", "保存密钥")}
              </button>
              {settings?.has_gemini_key && settings.gemini_key_source === "settings" && (
                <button type="button" disabled={running || saving} onClick={() => void saveKey(true)}>
                  {t("Clear", "清除")}
                </button>
              )}
            </div>
            <div className="ai-opt-row">
              <label>
                {t("Model", "模型")}
                <select value={model} disabled={running} onChange={e => setModel(e.target.value)}>
                  {(status?.gemini_models ?? [{ id: "gemini-2.5-flash-image", label: "Gemini 2.5 Flash Image" }]).map(m => (
                    <option key={m.id} value={m.id}>{m.label}</option>
                  ))}
                </select>
              </label>
              {setup.recipe === "recipe_a" ? (
                <label>
                  {t("Portrait Preset", "立绘拆分预设")}
                  <select value={preset} disabled={running} onChange={e => setPreset(e.target.value)}>
                    <option value="starter">{t("Starter (12 core parts)", "快速起步（12 核心部件）")}</option>
                    <option value="full">{t("Full Companion (18 parts + closed eyes/brows/arms)", "完整伴侣（18 部件 + 闭眼/眉/双臂）")}</option>
                  </select>
                </label>
              ) : setup.recipe === "recipe_c" ? (
                <label>
                  {t("Depth Layers", "景深层数")}
                  <select value={layerCount} disabled={running} onChange={e => setLayerCount(Number(e.target.value))}>
                    {[3, 4, 5, 6].map(n => <option key={n} value={n}>{n} {t("layers", "层")}</option>)}
                  </select>
                </label>
              ) : null}
              <button
                type="button"
                className="primary"
                disabled={running || (!settings?.has_gemini_key && !apiKeyDraft.trim())}
                onClick={() => void startSplit()}
              >
                {running ? t("Splitting…", "拆层中…") : t("Run AI Auto-Split", "开始 AI 拆层")}
              </button>
            </div>
            <small>{t("Extracts each part on pure white with exact head/face crop alignment, automatic floodfill matte cleanup, and per-part retry below.", "自动裁取头脸区域在纯白底上逐件提取并精准回贴，支持下方单件重抽。")}</small>
          </div>
        ) : (
          <div className="ai-fields">
            <div className="ai-key-row">
              <label>
                {t("ComfyUI Endpoint URL", "ComfyUI 服务地址")}
                <input
                  value={comfyUrl}
                  disabled={running || saving}
                  onChange={e => setComfyUrl(e.target.value)}
                />
              </label>
              <button type="button" disabled={running || probing} onClick={() => void saveComfyUrl()}>
                {probing ? t("Checking…", "检测中…") : t("Save & Test", "保存并检测")}
              </button>
            </div>

            {probe && (
              <div className={"ai-probe " + (probe.reachable ? "ok" : "off")}>
                {probe.reachable ? (
                  <>
                    <span>● {t("Connected", "已连接")}{probe.device ? ` (${probe.device})` : ""}</span>
                    <span>See-through: {probe.workflows.seethrough ? "✓" : "—"}</span>
                    <span>Qwen-Layered: {probe.workflows.qwen_layered ? (probe.models.qwen_unet.length ? "✓" : t("node ok, models missing", "缺模型权重")) : "—"}</span>
                  </>
                ) : (
                  <span>○ {t("ComfyUI offline — run 'Install Local AI (ComfyUI)' & 'Start + Local AI' in Pinokio, or point to a running ComfyUI URL.", "未检测到 ComfyUI — 请在 Pinokio 中点击「Install Local AI (ComfyUI)」并以「Start + Local AI」启动，或填写正在运行的 ComfyUI 地址。")}</span>
                )}
              </div>
            )}

            <div className="ai-opt-row">
              <label>
                {t("Workflow", "工作流")}
                <select value={workflow} disabled={running} onChange={e => setWorkflow(e.target.value as typeof workflow)}>
                  <option value="auto">{t("Auto (Best Available)", "自动选择")}</option>
                  <option value="seethrough">{t("See-through (Anime L2D PSD)", "See-through（二次元立绘拆层）")}</option>
                  <option value="qwen_layered">{t("Qwen-Image-Layered (2.5D / General)", "Qwen-Image-Layered（场景/通用拆层）")}</option>
                </select>
              </label>
              {workflow === "qwen_layered" || (workflow === "auto" && setup.recipe === "recipe_c") ? (
                <label>
                  {t("Layers", "层数")}
                  <input type="number" min={2} max={8} value={layerCount} disabled={running} onChange={e => setLayerCount(Number(e.target.value) || 4)} />
                </label>
              ) : (
                <label>
                  {t("Resolution", "分辨率")}
                  <select value={resolution} disabled={running} onChange={e => setResolution(Number(e.target.value))}>
                    <option value={1024}>1024 px</option>
                    <option value={1280}>1280 px</option>
                  </select>
                </label>
              )}
              <label>
                {t("Steps", "步数")}
                <input type="number" min={8} max={60} value={steps} disabled={running} onChange={e => setSteps(Number(e.target.value) || 30)} />
              </label>
              <label>
                {t("Seed", "种子")}
                <input type="number" value={seed} disabled={running} onChange={e => setSeed(Number(e.target.value) || 42)} />
              </label>
              <button type="button" className="primary" disabled={running || !probe?.reachable} onClick={() => void startSplit()}>
                {running ? t("Running…", "执行中…") : t("Run Local Split", "本地拆层")}
              </button>
            </div>
          </div>
        )}

        {externalJob && (
          <div className="ai-job-box" role="status">
            <div className="ai-job-head">
              <span>{externalJob.message}</span>
              <small>{externalJob.elapsed_s.toFixed(1)}s</small>
              {running && <button type="button" onClick={() => void cancelSplit()}>{t("Cancel", "取消")}</button>}
            </div>
            <progress max={1} value={externalJob.progress} />
          </div>
        )}

        {error && <div className="wizard-issues" role="alert">{error}</div>}
      </div>
    </details>
  );
}
