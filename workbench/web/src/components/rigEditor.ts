import type { Channel, Ease, RigBone, RigClip, RigPose, RigProject, Vec2 } from "../engine/rigTypes";

export interface SelectedKey {
  boneId: string;
  channel: Channel;
  t: number;
}

export interface RigEditorProps {
  busy: boolean;
  project: RigProject;
  clip: RigClip;
  bone: RigBone;
  mode: "animate" | "setup";
  tool: Channel;
  time: number;
  pose: RigPose;
  ease: Ease;
  autoKey: boolean;
  playing: boolean;
  speed: number;
  selectedKey: SelectedKey | null;
  selectBone(id: string): void;
  selectKey(key: SelectedKey | null): void;
  setClip(name: string): void;
  createClip(copy: boolean): void;
  renameClip(name: string): void;
  setEase(ease: Ease): void;
  setTool(channel: Channel): void;
  toggleStretch(): void;
  scrub(time: number): void;
  setAutoKey(enabled: boolean): void;
  togglePlay(): void;
  setSpeed(speed: number): void;
  insertKey(channel?: Channel): void;
  removeKey(): void;
  changePose(id: string, channel: Channel, value: number | Vec2, checkpoint?: boolean): void;
  edit(mutate: (draft: RigProject) => void, checkpoint?: boolean): void;
  checkpoint(): void;
}
