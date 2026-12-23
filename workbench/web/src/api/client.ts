import type { BakeVideoResult, CutsceneConfig } from "../engine/cutsceneTypes";
import type { Asset, LibraryCatalog, MeshRig, MetadataPatch, QaReport } from "../engine/types";
import type { BakeOptions, BakeResult, GodotExportResult, RigProject } from "../engine/rigTypes";

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "ApiError";
  }
}

export interface TaskLayerInfo {
  file: string;
  url: string;
  width: number;
  height: number;
  bbox: [number, number, number, number] | null;
  non_empty: boolean;
}

export interface PortraitBlueprintPart {
  id: string;
  source_file: string;
  z_index: number;
  group: string;
  parent: string;
  mesh: [number, number];
  clip_children?: boolean;
  clip_to?: string;
  pivot_mode?: string;
  variants?: Record<string, string>;
}

export interface PortraitBlueprint {
  character_id: string;
  label?: string;
  parts: PortraitBlueprintPart[];
}

export interface RigBlueprint {
  asset_id: string;
  parts: { id: string; bone_id: string; source_file: string; z_index: number }[];
  bones: { id: string; parent?: string; part_id?: string }[];
}

export interface TaskSetup {
  id: string;
  recipe: "recipe_a" | "recipe_b" | "recipe_c";
  title: string;
  canvas: [number, number];
  master_url: string | null;
  layers: TaskLayerInfo[];
  blueprint: PortraitBlueprint | RigBlueprint | CutsceneConfig | null;
  suggested_blueprint: PortraitBlueprint | RigBlueprint | CutsceneConfig;
  ready: boolean;
  issues: string[];
}

export interface CreateTaskPayload {
  recipe: "recipe_a" | "recipe_b" | "recipe_c";
  title?: string;
  asset_id?: string;
  master_b64?: string;
  master_filename?: string;
  psd_b64?: string;
  layers?: { filename: string; data_b64: string }[];
}

export interface ExtractorSettings {
  comfyui_url: string;
  gemini_model: string;
  has_gemini_key: boolean;
  gemini_key_hint: string;
  gemini_key_source: "settings" | "env" | "none";
}

export interface ComfyProbe {
  url: string;
  reachable: boolean;
  device: string;
  workflows: { seethrough: boolean; qwen_layered: boolean; rmbg: boolean };
  models: { qwen_unet: string[]; qwen_clip: string[]; qwen_vae: string[] };
  error: string;
}

export interface ExtractorStatus {
  settings: ExtractorSettings;
  gemini_models: { id: string; label: string }[];
  portrait_presets: Record<string, number>;
  comfyui: ComfyProbe | null;
}

export interface ExtractionJobInfo {
  id: string;
  task_id: string;
  backend: "gemini" | "comfyui";
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  progress: number;
  step: number;
  total_steps: number;
  message: string;
  logs: string[];
  result: Record<string, unknown> | null;
  error: string | null;
  elapsed_s: number;
  asset?: Asset;
  setup?: TaskSetup;
}

export interface ExtractRequest {
  backend: "gemini" | "comfyui";
  api_key?: string;
  model?: string;
  preset?: string;
  layer_count?: number;
  only_parts?: string[];
  comfyui_url?: string;
  workflow?: "auto" | "seethrough" | "qwen_layered";
  resolution?: number;
  steps?: number;
  seed?: number;
}

async function request<T>(url: string, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method,
    ...(body === undefined ? {} : {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    throw new ApiError(response.status, payload?.error ?? response.statusText);
  }
  return response.json() as Promise<T>;
}

const assetRoute = (id: string, action: string) => `/api/asset/${encodeURIComponent(id)}/${action}`;

export const api = {
  getSceneConfig: (id: string) => request<CutsceneConfig>(assetRoute(id, "scene-config")),
  putSceneConfig: (id: string, cfg: CutsceneConfig) =>
    request<{ok: boolean}>(assetRoute(id, "scene-config"), "PUT", cfg),
  bakeVideo: (id: string, opts: {ogv?: boolean; actor_snapshot_b64?: string}) =>
    request<BakeVideoResult>(assetRoute(id, "bake-video"), "POST", opts),
  transcodeVideo: async (id: string, blob: Blob, ogv: boolean): Promise<BakeVideoResult> => {
    const res = await fetch(assetRoute(id, "transcode-video") + "?ogv=" + (ogv ? "1" : "0"),
      { method: "POST", headers: {"Content-Type": blob.type || "video/webm"}, body: blob });
    if (!res.ok) throw new ApiError(res.status, (await res.json().catch(() => null))?.error ?? res.statusText);
    return res.json();
  },
  health: () => request<{ ok: true; root: string; version: "1.0" }>("/api/health"),
  library: () => request<LibraryCatalog>("/api/library"),
  createTask: (payload: CreateTaskPayload) =>
    request<{ ok: true; asset: Asset; setup: TaskSetup }>("/api/tasks", "POST", payload),
  deleteTask: (id: string) =>
    request<{ ok: true; deleted: string }>(`/api/library/${encodeURIComponent(id)}`, "DELETE"),
  getTaskSetup: (id: string) => request<TaskSetup>(assetRoute(id, "setup")),
  uploadTaskLayers: (
    id: string,
    payload: { layers?: { filename: string; data_b64: string }[]; master_b64?: string; master_filename?: string; psd_b64?: string; replace?: boolean }
  ) => request<{ ok: true; asset: Asset; setup: TaskSetup }>(assetRoute(id, "layers"), "POST", payload),
  deleteTaskLayer: (id: string, filename: string) =>
    request<{ ok: true; setup: TaskSetup }>(`/api/asset/${encodeURIComponent(id)}/layers/${encodeURIComponent(filename)}`, "DELETE"),
  buildTask: (id: string, blueprint?: PortraitBlueprint | RigBlueprint | CutsceneConfig) =>
    request<{ ok: true; asset: Asset; setup: TaskSetup }>(assetRoute(id, "build"), "POST", blueprint ? { blueprint } : {}),
  getExtractorStatus: (probe = false) =>
    request<ExtractorStatus>(`/api/extractors/status${probe ? "?probe=1" : ""}`),
  saveExtractorSettings: (patch: { comfyui_url?: string; gemini_model?: string; gemini_api_key?: string }) =>
    request<{ ok: true; settings: ExtractorSettings }>("/api/extractors/settings", "PATCH", patch),
  probeComfyui: (url?: string) =>
    request<ComfyProbe>("/api/extractors/probe-comfyui", "POST", url ? { url } : {}),
  startExtraction: (id: string, body: ExtractRequest) =>
    request<{ ok: true; job: ExtractionJobInfo }>(assetRoute(id, "extract"), "POST", body),
  getJob: (jobId: string) =>
    request<ExtractionJobInfo>(`/api/jobs/${encodeURIComponent(jobId)}`),
  cancelJob: (jobId: string) =>
    request<{ ok: true; job: ExtractionJobInfo }>(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, "POST"),
  patchLibrary: (id: string, edits: MetadataPatch) =>
    request<Asset>(`/api/library/${encodeURIComponent(id)}`, "PATCH", edits),
  getMeshRig: (id: string) => request<MeshRig>(assetRoute(id, "mesh-rig")),
  putMeshRig: (id: string, rig: MeshRig) =>
    request<{ ok: true }>(assetRoute(id, "mesh-rig"), "PUT", rig),
  previewMesh: (id: string) => request<MeshRig>(assetRoute(id, "preview-mesh"), "POST"),
  rebuildMesh: (id: string) => request<MeshRig>(assetRoute(id, "rebuild-mesh"), "POST"),
  runQa: (id: string) => request<QaReport>(assetRoute(id, "run-qa"), "POST"),
  getRigProject: (id: string) => request<RigProject>(assetRoute(id, "rig-project")),
  putRigProject: (id: string, project: RigProject) =>
    request<{ ok: true }>(assetRoute(id, "rig-project"), "PUT", project),
  rebuildRigProject: (id: string) => request<RigProject>(assetRoute(id, "rebuild-rig-project"), "POST"),
  exportGodot: (id: string) => request<GodotExportResult>(assetRoute(id, "export-godot"), "POST"),
  bakeSpritesheet: (id: string, body: BakeOptions) =>
    request<BakeResult>(assetRoute(id, "bake-spritesheet"), "POST", body),
};
