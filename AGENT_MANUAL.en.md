# Agent Authoring Manual

[简体中文](AGENT_MANUAL.md) · English

Confirm the master artwork version, target motion, or camera plan with the user first. Create an isolated task directory and save the approved master image as `original_clean.png`. Alignment, QA checks, and crop re-insertion all use the pixel coordinates of this image. Run all commands below from the repository root. Initialize a new task with `core/init_task.py` passing `--input <master_image>`, `--asset-id <english_id>`, and `--recipe recipe_a | recipe_b | recipe_c`. The command returns the new task directory.

## Layer Generation and Separation

Generate layers one by one using an image tool that supports reference images and true transparent PNGs, or separate them directly in an image editor against the master image. Always reference either the master image or a crop taken directly from it. Preserve proportions, framing, canvas size, and lighting direction. If generated artifacts need cleanup, clean and confirm the new master before splitting layers. Save every layer as a same-canvas PNG. Keep original master edges on visible parts, and paint behind seams that will be revealed during motion. Check alpha cleanliness on every layer; white fringe edges can be cleaned with `core/rig_tools.py clean` or local touch-ups. When the user requests staged sign-off, show both the individual part and its recomposited result.

## A · Live Portrait

Follow the [detailed Portrait Workflow](RECIPE_A_WORKFLOW.en.md) from master analysis, layer splitting, recomposition, rigging, weight painting, to motion verification. The bundled `tasks/whale` example contains 22 base parts and 3 expression variant textures. Open **Whale Girl** in the Asset Library to inspect iris clipping when blinking, lip motion when speaking, and spring-back on the whale tail. Use **Face Deform** to test head turns, independent eyelids, and custom warp layers, and **Mesh & Weights** to compare meshes across motions. Apply changes to the character, save tuning, and reopen to verify. Copy the task folder before rebuilding an example.

## B · Skeletal Rig Animation

The main example `tasks/goblin` includes 12 moving parts and 13 bones. Each leg's thigh, shin, and boot forms an independent chain attached to a fixed root bone, while pelvis, torso, head, and arms drive anticipation and swing. Open the Rig Studio, choose `attack`, inspect anticipation at `0.34 s` and the strike/follow-through at `0.46–0.53 s`, then play through recovery. Check the club tip arc and shoulder/elbow seams. Switch to `sweep` to compare a waist-height horizontal swing on the same skeleton between `0.42–0.71 s`. Side-view rigid parts keep grip position and club length intact; observe which perspective poses are needed when swinging across depth. An editable `rig_project.json` and runtime part textures are included. Export transparent spritesheets and per-frame PNGs directly from the Rig Studio when needed.

The `pendulum` exercise's `blueprint.json` defines part files, draw order, bone bindings, and hierarchy. For new assets, paint overlap regions around real joints and list parent bones before child bones. Recomposite over the master first, then place joints from overlaps or explicit landmarks. After copying the example to a new task directory, substitute your task path in the commands below:

```sh
python core/qa_verify.py --task-dir tasks/pendulum --all-transparent --order frame.png bob.png
python core/rig_tools.py pack --task-dir tasks/pendulum --blueprint tasks/pendulum/blueprint.json
python core/rig_project_builder.py --task-dir tasks/pendulum
```

`pack` emits `skeleton_spec.json` and `qa/b01_joint_overlap.png`—check that joints stay intact when rotated. The final command generates initial animation tracks and overwrites `rig_project.json`. To try the bundled clip, open it directly in the workbench; use a copy before rebuilding. Select `Swing`, tweak rotation keyframes, play back, and save. Export a Godot `.tscn` scene or spritesheet frames from the panel when game assets are needed, and verify frame count and joint positions on the exported sheet.

**Club Goblin · Weights & Stretch** lives in `tasks/goblin_skin`. Open it in Rig Studio and select `stretch_check` and `Elbow`. In **Animate** mode, click **Bone Stretch** and drag the bone tip near the wrist along the forearm; click again to return to the previous tool. Enable **Auto-Key** to record while dragging, select a diamond on the timeline and press `Delete` to remove a key, `Ctrl+Z` to undo, and `Ctrl+S` to save. In **Setup Rig** mode, pick forearm parts and bones to paint weights. Verify that at peak stretch the wrist carries the club cleanly, the club keeps its length, and the rear foot stays planted.

## C · 2.5D Parallax Scene

Confirm the master artwork first, then determine occlusion order from far to near. The Seaside Castle example stacks sea cliffs & sunset, courtyard & terrace, window & chamber, crystal chandelier, and canopy bed. Fill the distant backdrop completely, make window openings transparent, and paint background areas revealed when foreground elements shift. Place each layer in `layers/` and fill in filenames, depth `z`, camera keyframes, duration, and FPS following `tasks/castle/scene_config.json`.

```sh
python core/qa_verify.py --task-dir tasks/castle
python core/bake_25d_video.py --config tasks/castle/scene_config.json
```

Inspect `qa/qa_diff_sheet.png` to verify static reconstruction, then open the castle in Cutscene Studio and scrub to motion extremes to check window mullions, bed posts, and courtyard edges. Save camera changes once clean. Exported video is saved under `export/`; add `--ogv` if you need Ogg Theora output for Godot. To mount an animated portrait actor, select a portrait in the workbench and use Live Canvas Recording.

## Delivery

Record the task directory, master image version, delivered layer count, passed QA checks, and any remaining visible defects. Reopen the saved asset to verify persistence. Accept web preview, exported files, and game runtime outputs separately.
