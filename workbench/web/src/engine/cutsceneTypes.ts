import type { PerformanceId } from "./performances";

export type CutsceneEase = "smooth" | "linear" | "ease_in" | "ease_out";

export interface CameraKeyframe {
  t: number;          // 秒，[0, duration] 严格递增
  x: number;          // 相机横向偏移（透视世界单位）
  y: number;          // 相机纵向偏移
  z: number;          // 推拉 dolly_z（正值向前推进）
  yaw_deg: number;    // 水平偏航（°）
  pitch_deg: number;  // 俯仰角（°）
  zoom: number;       // 相对基础变焦倍率（默认 1.0）
  ease: CutsceneEase;
}

export interface CutsceneLayer {
  id?: string;
  label?: string;
  file: string;       // 相对 layers_dir
  z: number;          // 透视深度（正数，越大越远）
  visible?: boolean;  // 默认 true
  opacity?: number;   // 默认 1.0
  blur_sigma?: number;
  offset_x?: number;  // 静态水平微调 (px)
  offset_y?: number;  // 静态垂直微调 (px)
  scale?: number;     // 静态缩放 (默认 1.0)
  motion?: {
    bob_x?: number; bob_x_freq?: number;
    bob_y?: number; bob_y_freq?: number;
    rot_deg?: number; rot_freq?: number;
    rot_pivot?: [number, number];
    alpha_pulse?: number; alpha_freq?: number;
  };
}

export interface CutsceneActor {
  enabled: boolean;
  asset_id: string;
  z: number;                        // 如 820
  anchor: [number, number];         // 角色脚底中心在 1920x1080 归一化坐标，如 [0.50, 0.96]
  scale: number;                    // 角色高度占画布高度比例，如 0.88
  expression: "calm" | "happy" | "surprised" | "serious";
  performance?: "idle" | "sequence" | PerformanceId;
  performance_start?: number;
  performance_loop?: boolean;
  speaking: boolean;
  waist_wave_amp: number;           // 覆盖或缩放 S 曲线幅度
  slots: Record<string, string>;    // 如 { outfit: "bridge_officer", arms_pose: "sides_sleeve" }
  rim_light: number;                // 恒星轮廓光强度 0..1.5
  console_glow: number;             // 操作台青蓝反射光强度 0..1.5
  ambient_tint: string;             // 环境压暗冷色调 hex，如 "#0d1b32"
  ambient_strength: number;         // 环境混色强度 0..0.5
}

export interface CutsceneLights {
  enabled: boolean;
  pos: [number, number];            // 恒星在基准帧的归一化坐标 [0..1, 0..1]
  z: number;                        // 恒星透视深度，如 2800
  color: string;                    // 主恒星色，如 "#ffb85c"
  intensity: number;                // 总体光强 0..2
  rays: number;                     // 丁达尔体积光束 0..1.5
  flare: number;                    // 镜头眩光与横向拉丝 0..1.5
  console_color: string;            // 操作台冷光色，如 "#28d7ff"
  console_intensity: number;        // 操作台局部泛光强度 0..1.5
  pulse_speed: number;              // 恒星光脉动频率
}

export interface CutsceneFx {
  type: "none" | "starlight_dust" | "canyon_dust" | "embers" | "fairy_motes" | "stars";
  count: number;
  seed: number;
  wind_x?: number;                  // 粒子风速倍率（默认 1.0）
  wind_y?: number;
  brightness?: number;              // 粒子亮度倍率（默认 1.0）
}

export interface CutsceneConfig {
  width: number;
  height: number;
  fps: number;
  duration: number;
  focal_length: number;
  base_zoom: number;
  vignette: number;
  layers_dir: string;
  output_dir: string;
  qa_dir: string;
  output_name: string;
  camera_mode?: "orbit" | "keyframes";
  camera: { amp_x: number; amp_y: number; dolly_z: number; yaw_deg: number; pitch_deg: number };
  camera_keyframes?: CameraKeyframe[];
  fx: CutsceneFx;
  lights?: CutsceneLights;
  actor?: CutsceneActor;
  layers: CutsceneLayer[];
}

export interface BakeVideoResult {
  ok: boolean;
  mp4_url: string;
  ogv_url?: string | null;
  keyframes_url: string;
  frames: number;
  fps: number;
  size: [number, number];
}

export const defaultLights: CutsceneLights = {
  enabled: false, pos: [.687, .333], z: 2800, color: "#ffbe63", intensity: .92,
  rays: .65, flare: .58, console_color: "#28d7ff", console_intensity: .42, pulse_speed: .55,
};
export const defaultActor: CutsceneActor = {
  enabled: false, asset_id: "", z: 820, anchor: [.5, .98], scale: .88,
  expression: "calm", speaking: false, waist_wave_amp: .72, slots: {},
  rim_light: .8, console_glow: .42, ambient_tint: "#0c1b33", ambient_strength: .14,
};
