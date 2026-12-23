import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api/client";
import type { Asset } from "./engine/types";
import { TopBar, type Workspace } from "./components/TopBar";
import { LibraryView } from "./components/LibraryView";
import { PortraitStudio } from "./components/PortraitStudio";
import { RigStudio } from "./components/RigStudio";
import { CutsceneStudio, type CutsceneDrafts } from "./components/CutsceneStudio";
import { useI18n } from "./i18n";
import "./styles.css";

export default function App() {
  const { t } = useI18n();
  const [assets, setAssets] = useState<Asset[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<Workspace>("library");
  const [active, setActive] = useState("");
  const [activeRig, setActiveRig] = useState("");
  const [rigOpened, setRigOpened] = useState(false);
  const [activeScene,setActiveScene]=useState("");
  const drafts=useRef<CutsceneDrafts>(new Map());
  const scenes=assets.filter(a=>a.category==="cutscene");
  const scene=scenes.find(a=>a.id===activeScene) ?? scenes[0];
  const [toast, setToast] = useState<{ text: string }>();
  const notify = useCallback((text: string) => setToast({ text }), []);
  const refresh = useCallback(async () => {
    setAssets((await api.library()).assets);
    setError("");
  }, []);
  function load() {
    setLoading(true);
    refresh().catch(e => setError(String(e))).finally(() => setLoading(false));
  }
  useEffect(load, [refresh]);
  useEffect(() => {
    if (toast) {
      const timer = setTimeout(() => setToast(undefined), 4000);
      return () => clearTimeout(timer);
    }
  }, [toast]);
  const portrait = assets.find(a => a.id === active) ?? assets.find(a => a.category === "portrait");
  const [opened, setOpened] = useState(false);
  const rig = assets.find(a => a.category === "rig" && a.id === activeRig) ?? assets.find(a => a.category === "rig");
  function navigate(next: Workspace) {
    if (next === "portrait") setOpened(true);
    if (next === "rig") setRigOpened(true);
    setTab(next);
  }
  return <div className="app"><TopBar tab={tab} navigate={navigate}/>
    {loading ? <div className="empty">{t("Loading assets…", "正在读取资产…")}</div> : error ? <div className="empty">{error}<button onClick={load}>{t("Reconnect", "重新连接")}</button></div> : <>
      {tab === "library" && <LibraryView assets={assets} initialId="" notify={notify} refresh={refresh}
        update={asset => setAssets(items => items.map(a => a.id === asset.id ? asset : a))}
        open={asset => {
          if (asset.category === "rig") setActiveRig(asset.id);
          else if (asset.category === "cutscene") setActiveScene(asset.id);
          else setActive(asset.id);
          navigate(asset.category);
        }}/>}
      {opened && portrait && <div className="studio-host" hidden={tab !== "portrait"}><PortraitStudio key={portrait.id}
        asset={portrait} active={tab === "portrait"} notify={notify}/></div>}
      {tab === "portrait" && !portrait && <div className="empty">{t("No portrait assets yet", "尚无对白立绘资产")}</div>}
      {rigOpened && rig && <div className="studio-host" hidden={tab !== "rig"}><RigStudio key={rig.id}
        asset={rig} active={tab === "rig"} notify={notify}/></div>}
      {tab === "rig" && !rig && <div className="empty">{t("No skeletal rig assets yet", "尚无动作骨骼资产")}</div>}
      {tab === "cutscene" && (scene ? <CutsceneStudio key={scene.id} asset={scene} assets={assets}
        select={setActiveScene} drafts={drafts.current} notify={notify}/> : <div className="empty">{t("No cutscene assets yet", "尚无过场演出资产")}</div>)}
    </>}
    {toast && <div className="toast" role="status">{toast.text}</div>}
  </div>;
}
