import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { Asset } from "../engine/types";
import type { PerformanceId } from "../engine/performances";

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
    wave: "挥手打招呼",
    wink: "眨单眼",
    bow: "鞠躬",
    look: "侧望回眸",
    nod: "点头",
    shake: "摇头",
    surprise: "惊喜",
    welcome: "双臂欢迎",
  },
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

export interface I18nValue {
  locale: Locale;
  setLocale: (next: Locale) => void;
  t: (en: string, zh: string) => string;
  sample: (text: string) => string;
}

const I18nContext = createContext<I18nValue>({
  locale: "en",
  setLocale: () => {},
  t: (en) => en,
  sample: (text) => localizeSample(text, "en"),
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
  }), [locale, setLocale]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nValue {
  return useContext(I18nContext);
}
