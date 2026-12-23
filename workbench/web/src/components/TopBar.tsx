import type { Asset } from "../engine/types";
import { CATEGORIES, STATUSES, useI18n } from "../i18n";

export type Workspace = "library" | Asset["category"];
export const categories = CATEGORIES["en"];
export const statuses = STATUSES["en"];

export function TopBar({ tab, navigate }: { tab: Workspace; navigate: (tab: Workspace) => void }) {
  const { locale, setLocale, t } = useI18n();
  const cat = CATEGORIES[locale];
  const tabs: Record<Workspace, string> = { library: t("Library", "资产库"), ...cat };

  return <header className="topbar">
    <div className="brand"><b className="mark">L2D</b><strong>{t("L2D Workbench", "L2D 工作台")}</strong></div>
    <nav aria-label={t("Workspace", "工作区")}>{(Object.keys(tabs) as Workspace[]).map(key =>
      <button key={key} aria-current={key === tab ? "page" : undefined} onClick={() => navigate(key)}>{tabs[key]}</button>)}</nav>
    <div className="topbar-right">
      <button
        type="button"
        className="lang-toggle"
        aria-label={t("Switch language to Chinese", "切换界面语言为英文")}
        title={t("Switch UI language (English / 中文)", "切换界面语言（English / 中文）")}
        onClick={() => setLocale(locale === "en" ? "zh-CN" : "en")}
      >
        {locale === "en" ? "EN / 中文" : "中文 / EN"}
      </button>
      <small className="local">{t("Local Workspace", "本地工作区")}</small>
    </div>
  </header>;
}
