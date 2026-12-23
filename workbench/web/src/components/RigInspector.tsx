import { useRef, useState } from "react";
import { isValidClipName, dragRigBoneHandle, reparentRigBone, setKeyframeEase } from "../engine/rigKinematics";
import type { Channel, Ease, Vec2 } from "../engine/rigTypes";
import type { RigEditorProps } from "./rigEditor";
import { useI18n } from "../i18n";

function NumberField({ label, value, commit, valid = Number.isFinite }: {
  label: string; value: number; commit: (value: number) => void; valid?: (value: number) => boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return <label className="rig-number">{label}<input type="number" step="any" value={draft ?? Number(value.toFixed(4))}
    onChange={e => setDraft(e.target.value)} onKeyDown={e => {
      if (e.key === "Enter") e.currentTarget.blur();
      if (e.key === "Escape") setDraft(null);
    }} onBlur={() => {
      if (draft?.trim()) {
        const next = Number(draft);
        if (Number.isFinite(next) && valid(next) && next !== value) commit(next);
      }
      setDraft(null);
    }}/></label>;
}

function PoseSlider({ label, value, limit, commit }: {
  label: string; value: number; limit: number; commit: (value: number, checkpoint: boolean) => void;
}) {
  const { t } = useI18n();
  const dragging = useRef(false), changed = useRef(false);
  const bound = Math.max(limit, Math.ceil(Math.abs(value) / limit) * limit);
  return <div className="rig-slider"><NumberField label={label} value={value} commit={v => commit(v, true)}/>
    <input type="range" aria-label={label + t(" slider", "滑块")} min={-bound} max={bound} step="0.1" value={value}
      onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); dragging.current = true; changed.current = false; }}
      onLostPointerCapture={() => { dragging.current = false; }}
      onChange={e => { commit(e.target.valueAsNumber, !dragging.current || !changed.current); changed.current = true; }}/>
  </div>;
}

function ClipControls({ project, clip, setClip, createClip, renameClip, edit, ease, setEase, scrub, selectKey, time }: RigEditorProps) {
  const { t } = useI18n();
  const easings: Record<Ease, string> = {
    smooth: t("Smooth", "平滑"),
    linear: t("Linear", "线性"),
    ease_in: t("Ease In", "缓入"),
    ease_out: t("Ease Out", "缓出"),
    step: t("Step", "保持"),
  };
  const easeOptions = Object.entries(easings).map(([key, label]) => <option key={key} value={key}>{label}</option>);
  const [durationError, setDurationError] = useState("");
  const [name, setName] = useState(clip.name);
  const nameError = name === clip.name ? "" : !isValidClipName(name)
    ? t("Clip name is empty, contains invalid characters, or is reserved.", "动作名为空、含禁用字符或属于保留名。")
    : Object.hasOwn(project.clips, name) ? t("A clip with this name already exists.", "已有同名动作。") : "";
  const names = Object.keys(project.clips);
  if (!names.length) return <section className="rig-settings"><h3>{t("Animation Clip", "动作片段")}</h3>
    <button onClick={() => createClip(false)}>{t("New Clip", "新建动作")}</button></section>;
  return <section className="rig-settings"><h3>{t("Animation Clip", "动作片段")}</h3>
    <label className="rig-field">{t("Current Clip", "当前动作")}<select value={clip.name} onChange={e => setClip(e.target.value)}>
      {names.map(name => <option key={name}>{name}</option>)}</select></label>
    <div className="rig-actions"><button onClick={() => createClip(false)}>{t("New", "新建")}</button>
      <button onClick={() => createClip(true)}>{t("Duplicate", "复制")}</button>
      <button disabled={names.length < 2} onClick={() => {
        const next = names.find(n => n !== clip.name);
        if (next) { edit(d => { delete d.clips[clip.name]; }); setClip(next); }
      }}>{t("Delete", "删除动作")}</button></div>
    <form className="rig-rename" onSubmit={e => {
      e.preventDefault();
      if (!nameError && name !== clip.name) renameClip(name);
    }}>
      <label>{t("Rename", "重命名")}<input value={name} aria-invalid={!!nameError} aria-describedby={nameError ? "rig-name-error" : undefined}
        onChange={e => setName(e.target.value)} onKeyDown={e => {
          if (e.key === "Escape") setName(clip.name);
          if (e.key === "Enter" && e.nativeEvent.isComposing) e.preventDefault();
        }}/></label><button disabled={!!nameError || name === clip.name}>{t("Apply", "应用")}</button>
    </form>
    {nameError && <small id="rig-name-error" role="alert" className="warn">{nameError}</small>}
    <div className="rig-num-pair">
      <NumberField label={t("Duration (s)", "时长 (秒)")} value={clip.duration} valid={v => v > 0} commit={duration => {
        // Preserve relative timing when stretching the clip, including keys at its end.
        const c = structuredClone(clip);
        const scaleTime = (tVal: number) => Math.min(1, tVal / clip.duration) * duration;
        for (const track of Object.values(c.tracks)) {
          for (const channel of ["rotation", "position", "stretch"] as const) {
            let previous = -1;
            for (const key of track[channel] ?? []) {
              const tScaled = scaleTime(key.t);
              if (!Number.isFinite(tScaled) || tScaled <= previous) {
                setDurationError(t("Cannot scale to this duration: keyframes would overlap.", "无法缩放到此时长，关键帧时间会重叠。")); return;
              }
              previous = tScaled; key.t = tScaled;
            }
          }
        }
        setDurationError("");
        c.duration = duration;
        edit(d => { d.clips[clip.name] = c; });
        selectKey(null); scrub(scaleTime(time));
      }}/>
      <NumberField label={t("FPS", "帧率 (FPS)")} value={clip.fps} valid={v => Number.isInteger(v) && v > 0} commit={fps => edit(d => { d.clips[clip.name].fps = fps; })}/>
    </div>
    {durationError && <small role="alert" className="warn">{durationError}</small>}
    <label className="check"><input type="checkbox" checked={clip.loop} onChange={e => {
      const loop = e.target.checked; edit(d => { d.clips[clip.name].loop = loop; });
    }}/>{t("Loop Playback", "循环播放")}</label>
    <label className="rig-field">{t("New Key Easing", "新帧插值")}<select value={ease} onChange={e => setEase(e.target.value as Ease)}>{easeOptions}</select></label>
  </section>;
}

export function RigInspector(props: RigEditorProps) {
  const { t } = useI18n();
  const easings: Record<Ease, string> = {
    smooth: t("Smooth", "平滑"),
    linear: t("Linear", "线性"),
    ease_in: t("Ease In", "缓入"),
    ease_out: t("Ease Out", "缓出"),
    step: t("Step", "保持"),
  };
  const easeOptions = Object.entries(easings).map(([key, label]) => <option key={key} value={key}>{label}</option>);
  const { project, bone, mode, edit, selectedKey: key, clip } = props;
  const posed = props.pose[bone.id] ?? { dx: 0, dy: 0, rotationDeg: 0 };
  const blocked = new Set([bone.id]);
  for (const b of project.bones) if (blocked.has(b.parent)) blocked.add(b.id);
  const keyframe = key && clip.tracks[key.boneId]?.[key.channel]?.find(k => k.t === key.t);
  function changeHandle(handle: "pivot" | "tip", axis: number, value: number) {
    const point: Vec2 = [...(handle === "pivot" ? bone.pivot_canvas : bone.tip_canvas)];
    point[axis] = value;
    edit(d => { dragRigBoneHandle(d, bone.id, handle, point); });
  }
  function editPose(channel: Channel, value: number | Vec2, checkpoint: boolean) {
    props.setTool(channel); props.changePose(bone.id, channel, value, checkpoint);
  }
  return <aside className="rig-side rig-inspector" aria-label={t("Bone properties", "骨骼属性")}><h2>{t("Bone Properties", "骨骼属性")}</h2>
    <div className="rig-side-scroll" key={bone.id + "/" + clip.name}>
      <section className="rig-settings"><h3 className="rig-bone-title">{bone.id}</h3>
        {mode === "animate" && !clip.name ? <small>{t("Create a clip to edit keyframes.", "新建动作后可编辑关键帧。")}</small> : mode === "animate" ? <>
          <button aria-pressed={props.tool === "stretch"} onClick={props.toggleStretch}>{t("Bone Stretch", "骨骼拉伸")}</button>
          {props.tool === "stretch" && <small>{t("Drag the bone tip along the bone axis on the canvas to stretch or compress.", "在画布上按住骨尖，沿骨骼方向向外拖长，向内拖短。")}</small>}
          <label className="check"><input type="checkbox" checked={props.autoKey}
            onChange={event => props.setAutoKey(event.target.checked)}/>{t("Auto-Key", "自动关键帧（Auto-Key）")}</label>
          <NumberField label={t("Bone Stretch (×)", "骨轴拉伸（倍）")} value={posed.stretch ?? 1} valid={v=>v>=.1 && v<=4} commit={v=>editPose("stretch",v,true)}/>
          <button onClick={()=>props.insertKey("stretch")}>{t("Key Stretch", "插拉伸帧")}</button>
          <PoseSlider label={t("Rotation (°)", "旋转 (°)")} value={posed.rotationDeg} limit={180} commit={(v,c) => editPose("rotation", v, c)}/>
          <PoseSlider label={t("Offset X (px)", "位移 X (px)")} value={posed.dx} limit={200} commit={(v,c) => editPose("position", [v, posed.dy], c)}/>
          <PoseSlider label={t("Offset Y (px)", "位移 Y (px)")} value={posed.dy} limit={200} commit={(v,c) => editPose("position", [posed.dx, v], c)}/>
          <div className="rig-actions"><button onClick={() => props.insertKey("rotation")}>{t("Key Rotation", "插旋转帧")}</button>
            <button onClick={() => props.insertKey("position")}>{t("Key Position", "插位移帧")}</button></div>
          {key && keyframe && <label className="rig-field">{t("Selected Key Easing", "选中帧插值")}<select value={keyframe.ease} onChange={e => {
            const easeVal = e.target.value as Ease; edit(d => { setKeyframeEase(d.clips[clip.name], key.boneId, key.channel, key.t, easeVal); });
          }}>{easeOptions}</select></label>}
        </> : <>
          <label className="rig-field">{t("Parent Bone", "父骨骼")}<select value={bone.parent} disabled={!bone.parent}
            onChange={e => { const parent = e.target.value; edit(d => { reparentRigBone(d, bone.id, parent); }); }}>
            {!bone.parent && <option value="">{t("Root", "根节点")}</option>}
            {project.bones.filter(b => !blocked.has(b.id)).map(b => <option key={b.id}>{b.id}</option>)}</select></label>
          {(["pivot", "tip"] as const).map(handle => <div className="rig-num-pair" key={handle}>
            {([0, 1] as const).map(i => <NumberField key={i} label={(handle === "pivot" ? t("Pivot ", "枢轴 ") : t("Tip ", "末梢 ")) + (i ? "Y" : "X")}
              value={bone[handle === "pivot" ? "pivot_canvas" : "tip_canvas"][i]} commit={v => changeHandle(handle, i, v)}/>)}
          </div>)}
          <NumberField label={t("Local Rotation (°)", "局部旋转 (°)")} value={bone.local_rot_deg} commit={v => edit(d => { d.bones.find(b => b.id === bone.id)!.local_rot_deg = v; })}/>
          <div className="rig-num-pair">{([0, 1] as const).map(i => <NumberField key={i} label={t("Scale ", "平面缩放 ") + (i ? "Y" : "X")}
            value={bone.local_scale[i]} valid={v => v !== 0} commit={v => edit(d => { d.bones.find(b => b.id === bone.id)!.local_scale[i] = v; })}/>)}</div>
        </>}
      </section>
      <ClipControls {...props}/>
    </div>
  </aside>;
}
