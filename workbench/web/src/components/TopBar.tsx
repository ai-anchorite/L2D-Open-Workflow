import type { Asset } from "../engine/types";

export type Workspace = "library" | Asset["category"];
export const categories = { portrait: "对白立绘", rig: "动作骨骼", cutscene: "过场演出" };
export const statuses = { raw: "原始素材", washed: "已洗图", layered: "已拆层", rigged: "已绑骨调校", approved: "已验收定稿" };
const tabs = { library: "资产库", ...categories };

export function TopBar({ tab, navigate }: { tab: Workspace; navigate: (tab: Workspace) => void }) {
  return <header className="topbar">
    <div className="brand"><b className="mark">L2D</b><strong>L2D 工作台</strong></div>
    <nav aria-label="工作区">{(Object.keys(tabs) as Workspace[]).map(key =>
      <button key={key} aria-current={key === tab ? "page" : undefined} onClick={() => navigate(key)}>{tabs[key]}</button>)}</nav>
    <small className="local">本地工作区</small>
  </header>;
}
