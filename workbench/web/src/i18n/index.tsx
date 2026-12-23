import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { Asset } from "../engine/types";
import type { PerformanceId } from "../engine/performances";
import type { Driver, Region } from "../engine/faceDeformers";

export type Locale = "en" | "zh-CN";

const STORAGE_KEY = "l2d.workbench.locale";

function readInitialLocale(): Locale {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === "en" || saved === "zh-CN") return saved;
  } catch {
    // Ignore storage errors in restricted contexts or tests.
  }
  return "en";
}

let activeLocale: Locale = typeof window === "undefined" ? "en" : readInitialLocale();

export function getLocale(): Locale {
  return activeLocale;
}

export function pick<T>(locale: Locale, en: T, zh: T): T {
  return locale === "zh-CN" ? zh : en;
}

export const CATEGORIES: Record<Locale, Record<Asset["category"], string>> = {
  en: { portrait: "Portrait", rig: "Skeletal Rig", cutscene: "Cutscene" },
  "zh-CN": { portrait: "对白立绘", rig: "动作骨骼", cutscene: "过场演出" },
};

export const STATUSES: Record<Locale, Record<Asset["status"], string>> = {
  en: { raw: "Raw", washed: "Cleaned", layered: "Layered", rigged: "Rigged", approved: "Approved" },
  "zh-CN": { raw: "原始素材", washed: "已洗图", layered: "已拆层", rigged: "已绑骨调校", approved: "已验收定稿" },
};

export const PERFORMANCE_LABELS: Record<Locale, Record<PerformanceId, string>> = {
  en: {
    wave: "Wave",
    wink: "Wink",
    bow: "Bow",
    look: "Look Back",
    nod: "Nod",
    shake: "Shake Head",
    surprise: "Surprise",
    welcome: "Welcome",
  },
  "zh-CN": {
    wave: "挥手",
    wink: "眨单眼",
    bow: "鞠躬",
    look: "侧望回眸",
    nod: "点头",
    shake: "摇头",
    surprise: "惊喜",
    welcome: "展臂",
  },
};

export const REGION_LABELS: Record<Locale, Record<Region, string>> = {
  en: { face: "Full Face", eye_L: "Left Eye", eye_R: "Right Eye", brows: "Brows", mouth: "Mouth" },
  "zh-CN": { face: "全脸", eye_L: "左眼", eye_R: "右眼", brows: "双眉", mouth: "嘴部" },
};

export const DRIVER_LABELS: Record<Locale, Record<Driver, string>> = {
  en: {
    constant: "Always On",
    left: "Turn Left",
    right: "Turn Right",
    up: "Look Up",
    down: "Look Down",
    blinkL: "Left Eye Close",
    blinkR: "Right Eye Close",
    open: "Mouth Open",
    smile: "Smile",
    round: "Round Lips",
  },
  "zh-CN": {
    constant: "常驻",
    left: "转向画面左侧",
    right: "转向画面右侧",
    up: "抬头",
    down: "低头",
    blinkL: "左眼闭合",
    blinkR: "右眼闭合",
    open: "张嘴",
    smile: "微笑",
    round: "圆唇",
  },
};

export const CAMERA_PRESET_LABELS: Record<Locale, Record<string, string>> = {
  en: {
    "电影缓推": "Cinematic Dolly",
    "静谧巡视": "Calm Pan",
    "史诗环绕": "Epic Orbit",
  },
  "zh-CN": {
    "电影缓推": "电影缓推",
    "静谧巡视": "静谧巡视",
    "史诗环绕": "史诗环绕",
  },
};

const AUDIT_LABELS_EN: Record<string, string> = {
  "转头与侧倾": "Head Yaw & Roll",
  "抬头与低头": "Head Pitch",
  "挥手": "Wave",
  "眨单眼": "Wink",
  "鞠躬": "Bow",
  "侧望回眸": "Look Back",
  "点头": "Nod",
  "摇头": "Shake Head",
  "惊喜": "Surprise",
  "展臂": "Welcome",
};

const ENGINE_MESSAGES_EN: Record<string, string> = {
  "透明图层中独立碎片过多，请清理孤立噪点后重试": "Too many disconnected islands in the alpha layer; clean up stray noise and retry.",
  "图层完全透明，无法生成网格": "Layer is completely transparent; cannot generate mesh.",
  "贴图尺寸或画布范围无效": "Invalid texture dimensions or canvas bounds.",
  "网格中没有有效的三角边": "No valid triangle edges found in mesh.",
  "请选择参与绑定的骨骼，每根骨骼只选一次": "Select bones to bind (each bone once).",
  "请检查网格尺寸与过渡宽度": "Check mesh dimensions and transition softness.",
  "找不到需要检查的部件": "Target part not found for inspection.",
  "网格中有无效三角形": "Mesh contains invalid triangles.",
  "当前没有可检查的动作": "No motions available to audit.",
  "过场舞台需要 WebGL2": "Cutscene stage requires WebGL2.",
  "舞台着色器初始化失败": "Failed to initialize stage shader.",
  "骨骼变换不可逆": "Bone transform is singular (non-invertible).",
  "请选择父骨骼": "Please select a parent bone.",
  "权重网格预览需要 WebGL 2": "Mesh weight preview requires WebGL2.",
  "网格着色器链接失败": "Failed to link mesh shader.",
  "该顶点缺少可用的未锁定骨骼": "Vertex has no available unlocked bone.",
  "保留锁定权重需要相同的顶点序列，请先迁移参考网格": "Preserving locked weights requires matching vertex order; transfer reference mesh first.",
  "源网格缺少可用的蒙皮权重": "Source mesh has no usable skin weights.",
};

const BUNDLED_ZH_TO_EN: Record<string, string> = {
  "鲸鱼娘": "Whale Girl",
  "木棍哥布林": "Club Goblin",
  "木棍哥布林 · 权重与拉伸": "Club Goblin · Weights & Stretch",
  "钟摆": "Pendulum",
  "海崖城堡卧室": "Seaside Castle Bedroom",
  "海崖与落日": "Sea Cliffs & Sunset",
  "庭院与露台": "Courtyard & Terrace",
  "卧室与拱窗": "Window & Chamber",
  "水晶吊灯": "Crystal Chandelier",
  "帷幔大床": "Canopy Bed",
  "鲸尾": "Whale Tail",
};

/** Translate known bundled sample titles/labels in English mode without mutating saved JSON. */
export function localizeSample(text: string, locale: Locale): string {
  if (locale === "zh-CN") return text;
  return BUNDLED_ZH_TO_EN[text] ?? text;
}

export function localizeAuditLabel(label: string, locale: Locale): string {
  if (locale === "zh-CN") return label;
  return AUDIT_LABELS_EN[label] ?? label;
}

export function localizeEngineText(message: string, locale: Locale): string {
  if (locale === "zh-CN") return message;
  if (ENGINE_MESSAGES_EN[message]) return ENGINE_MESSAGES_EN[message];
  if (message.startsWith("Error: ")) {
    const body = message.slice(7);
    if (ENGINE_MESSAGES_EN[body]) return ENGINE_MESSAGES_EN[body];
  }
  if (message.startsWith("图层加载失败 · ")) return "Failed to load layer · " + message.slice("图层加载失败 · ".length);
  if (message.startsWith("找不到演出立绘 · ")) return "Actor portrait not found · " + message.slice("找不到演出立绘 · ".length);
  return message;
}

export interface I18nValue {
  locale: Locale;
  setLocale: (next: Locale) => void;
  t: (en: string, zh: string) => string;
  sample: (text: string) => string;
  engineText: (message: string) => string;
}

const I18nContext = createContext<I18nValue>({
  locale: "en",
  setLocale: () => {},
  t: (en) => en,
  sample: (text) => localizeSample(text, "en"),
  engineText: (message) => localizeEngineText(message, "en"),
});

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(readInitialLocale);

  const setLocale = useCallback((next: Locale) => {
    activeLocale = next;
    setLocaleState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Ignore storage errors.
    }
  }, []);

  useEffect(() => {
    activeLocale = locale;
    document.documentElement.lang = locale;
    document.title = locale === "zh-CN" ? "L2D 工作台" : "L2D Workbench";
  }, [locale]);

  const value = useMemo<I18nValue>(() => ({
    locale,
    setLocale,
    t: (en, zh) => (locale === "zh-CN" ? zh : en),
    sample: (text) => localizeSample(text, locale),
    engineText: (message) => localizeEngineText(message, locale),
  }), [locale, setLocale]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nValue {
  return useContext(I18nContext);
}
