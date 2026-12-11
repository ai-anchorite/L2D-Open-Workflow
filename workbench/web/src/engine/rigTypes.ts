import type { Vec2 } from "./types";
export type { Vec2 } from "./types";

export type Ease = "smooth" | "linear" | "ease_in" | "ease_out" | "step";
export type Channel = "position" | "rotation" | "stretch";
export interface RigKey<T extends number | Vec2 = number | Vec2> {
  t: number;
  v: T;
  ease: Ease;
}
export interface RigTrack {
  stretch?: RigKey<number>[];
  position?: RigKey<Vec2>[];
  rotation?: RigKey<number>[];
}
export interface RigClip {
  name: string;
  fps: number;
  duration: number;
  loop: boolean;
  tracks: Record<string, RigTrack>;
}
export interface RigBone {
  id: string;
  parent: string;
  part_id: string;
  pivot_canvas: Vec2;
  tip_canvas: Vec2;
  pivot_in_root?: Vec2;
  pivot_source?: string;
  local_pos: Vec2;
  local_rot_deg: number;
  local_scale: Vec2;
  length: number;
  rest_angle_deg: number;
  helper: boolean;
  custom: boolean;
}
type Rect = [number, number, number, number];
export interface RigPart {
  mesh?: import("./types").Mesh;
  id: string;
  bone_id: string;
  file: string;
  z_index: number;
  bounds_canvas: Rect;
  bounds_in_root: Rect;
  visible: boolean;
  locked: boolean;
}
export interface RigProject {
  schema: "l2d_rig_project/1.0";
  asset_id: string;
  canvas_size: Vec2;
  root_canvas: Vec2;
  default_scale: number;
  bones: RigBone[];
  parts: RigPart[];
  clips: Record<string, RigClip>;
}
export interface BonePose { stretch?: number; dx: number; dy: number; rotationDeg: number }
export type RigPose = Record<string, BonePose>;
export interface Affine { a: number; b: number; c: number; d: number; tx: number; ty: number }
export interface RigSolution {
  restWorld: Record<string, Affine>;
  poseWorld: Record<string, Affine>;
  skinDelta: Record<string, Affine>;
}
export interface GodotExportResult { ok: true; tscn: string; res_path: string; clips: string[] }
export interface BakeOptions { clip: string; fps?: number; size?: string; scale?: number; anchor?: string }
export interface BakeResult {
  ok: true;
  clip: string;
  frame_count: number;
  grid: string;
  cell_size: Vec2;
  sheet_size: Vec2;
  sheet_url: string;
  manifest_url: string;
  qa_contact_url: string;
}
