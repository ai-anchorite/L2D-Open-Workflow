/** Rig wire formats. Mesh positions and bone endpoints are full-canvas pixels, +Y down. */
export type Vec2 = [number, number];
export type ExpressionName = "calm" | "happy" | "surprised" | "serious";
export type FramingName = "dialogue_bust" | "face_closeup" | "full_body";

export interface Bone {
  id: string;
  parent: string | null;
  chain_id: string | null;
  chain_index: number;
  head: Vec2;
  tail: Vec2;
  radius: number;
  falloff: number;
  role: string;
  custom: boolean;
}

export interface Mesh {
  vertices: number[];
  uvs: number[];
  triangles: number[];
  bone_ids: string[];
  locked_bones?: string[];
  skin_indices: number[];
  skin_weights: number[];
  deform_mode: "lbs" | "face_cage";
}

export interface RigPart {
  id: string;
  file: string;
  z_index: number;
  group: string;
  parent: string;
  bounds: [number, number, number, number];
  pivot: Vec2;
  parallax: Vec2;
  clip_to: string;
  clip_children: boolean;
  anime_overlay_alpha: number;
  lip_tilt_deg: number;
  cast_shadow_on: string;
  variants: Record<string, string>;
  /** Higher-density versions of exactly the same normalized UV rectangles. */
  hd_file?: string;
  /** Optional occluded artwork behind this part, using its exact mesh and UV. */
  underlay_file?: string;
  hd_variants?: Record<string,string>;
  visible: boolean;
  locked: boolean;
  mesh: Mesh;
}

export type PartOverride = Partial<Pick<RigPart, "file" | "hd_file" | "underlay_file" | "bounds" | "pivot" | "z_index" | "visible" | "mesh">> & {
  arm_sway_scale?: number;
};

export interface SlotOption {
  id: string;
  label: string;
  thumb?: string;
  parts: Record<string, PartOverride>;
}

export interface SlotGroup {
  id: string;
  label: string;
  default_option: string;
  options: SlotOption[];
}

export interface Expression {
  brow_y: number;
  brow_angle: number;
  mouth_smile: number;
  mouth_open_bias: number;
  eye_open_bias: number;
}

export interface MotionParams {
  mouse_follow: boolean;
  auto_breath: boolean;
  auto_blink: boolean;
  speaking: boolean;
  head_yaw_max: number;
  head_pitch_max: number;
  head_roll_max: number;
  face_3d_depth: number;
  waist_wave_enabled: boolean;
  waist_wave_amp: number;
  waist_counter_ratio?: number;
  waist_wave_speed: number;
  bust_bounce: number;
  cloth_sway: number;
  hair_sway: number;
  wind_strength: number;
  wind_angle_deg: number;
  active_expression: ExpressionName;
}

interface SpringTuning {
  stiffness: number;
  damping: number;
  reaction: number;
}

export interface PhysicsChain extends SpringTuning {
  id: string;
  label: string;
  bone_ids: string[];
  max_angle_deg: number;
  gravity_bias: number;
  wind_scale: number;
}

export interface MeshRig {
  schema: "l2d_mesh_rig/2.0";
  recipe: "recipe_a_portrait";
  character_id: string;
  label: string;
  canvas: Vec2;
  anchors: { body_pivot: Vec2; neck_pivot: Vec2; head_pivot: Vec2 };
  framing: Record<FramingName, { zoom: number; focus: Vec2 }>;
  character_overrides: Record<string, unknown>;
  physics: Array<SpringTuning & { id: string; links: number; max_angle: number }>;
  bones: Bone[];
  parts: RigPart[];
  slot_groups?: SlotGroup[];
  active_slots?: Record<string, string>;
  physics_chains: PhysicsChain[];
  motion_params: MotionParams;
  expressions: Partial<Record<ExpressionName, Expression>>;
}

/** Transient preview state. Rotation is in radians, local translation in pixels. */
export interface Pose {
  bones: Record<string, { rotation: number; dx: number; dy: number }>;
  yaw: number;
  pitch: number;
  roll: number;
  gazeX: number;
  gazeY: number;
  eyeOpen: number;
  eyeOpenL?: number;
  eyeOpenR?: number;
  elbowR?: number;
  wristR?: number;
  pullBack?: number;
  mouthOpen: number;
  mouthSmile: number;
  mouthRound?: number;
  browY: number;
  browAngle: number;
}

export interface LibraryEntry {
  id: string;
  task_dir: string;
  recipe: "recipe_a" | "recipe_b" | "recipe_c";
  category: "portrait" | "rig" | "cutscene";
  title: string;
  tags: string[];
  notes: string;
  status: "raw" | "washed" | "layered" | "rigged" | "approved";
  updated_at: string;
}

export interface Asset extends LibraryEntry {
  thumb_url: string | null;
  wash_compare_url: string | null;
  qa_diff_url: string | null;
  qa_layers_url: string | null;
  qa_ok: boolean | null;
  psnr_db: number | null;
  layer_count: number;
  has_mesh_rig: boolean;
  has_rig_project?: boolean;
  has_rig_json: boolean;
  has_skeleton_spec: boolean;
  has_scene_config: boolean;
}

export interface LibraryCatalog<T extends LibraryEntry = Asset> {
  schema: "l2d_library/1.0";
  assets: T[];
}

export type MetadataPatch = Partial<Pick<LibraryEntry, "title" | "tags" | "notes" | "status">>;

export interface QaReport {
  schema: "l2d_qa/1.0";
  ok: boolean;
  base_size: Vec2;
  layer_count: number;
  G03_rest_fidelity: { pass: boolean; mae_rgb: number; mae_alpha: number; psnr_db: number } | null;
  layers: Array<{
    file: string;
    path: string;
    size: Vec2;
    mode: string;
    has_alpha: boolean;
    alpha0_pct: number;
    semi_alpha_pct: number;
    gates: {
      G01_true_rgba: boolean;
      G04_white_fringe: { pass: boolean; fringe_px: number; fringe_pct: number; green_spill_px: number };
      G05_bg_slivers: { pass: boolean; sliver_count: number; sliver_px: number; cleaned: boolean };
    };
    warnings: string[];
    ok: boolean;
  }>;
  artifacts: { recomposited: string; composite_sheet: string; diff_sheet: string | null };
}
