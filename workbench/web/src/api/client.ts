import type { BakeVideoResult, CutsceneConfig } from "../engine/cutsceneTypes";
import type { Asset, LibraryCatalog, MeshRig, MetadataPatch, QaReport } from "../engine/types";
import type { BakeOptions, BakeResult, GodotExportResult, RigProject } from "../engine/rigTypes";

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "ApiError";
  }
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
