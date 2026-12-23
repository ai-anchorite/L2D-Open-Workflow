# Recipe A · From Character Artwork to Live Portrait

[简体中文](RECIPE_A_WORKFLOW.md) · English

**Delivery goal: the character animates as expected in the web workbench, and saved bones and weights remain intact after reloading.** Work through master analysis, layer splitting, recomposition QA, workbench import, rigging & weight painting, interactive preview, and saving. If any batch of parts fails to reproduce the original artwork, fix it in that batch. When the user asks for step-by-step confirmation, share visual check sheets at each milestone.

Run the PowerShell commands below from the project root using Python 3.11+ and the packages in `requirements.txt`.

## 1. Analyze the Master Artwork and List Moving Parts

Review the user-approved master portrait alongside the transparency, single-hop splitting, facial alignment, and rigging rules in [AGENT_MANUAL.en.md](AGENT_MANUAL.en.md). Note the target motions—for instance, which eye the bangs pass over during a head turn, where the upper lip stays anchored while speaking, or what cuff is exposed when raising an arm. Use those motions to decide layer count, separating base parts from mutually exclusive variants (closed eyes, open mouth, etc.).

```powershell
$meta = python core/init_task.py --input $source --recipe recipe_a --asset-id $assetId | ConvertFrom-Json
$task = $meta.task_dir
python core/portrait_pipeline.py prepare --task-dir $task
```

Set `$source` to the master image path and `$assetId` to an English identifier for the character. When resuming an existing task, set `$task` directly and keep using the approved `original_clean.png`.

For a new blueprint, copy `stage0/blueprint.example.json` to `rig_blueprint.json` in the task root. Add or remove parts to fit the artwork and specify `id`, `source_file`, `z_index`, `parent`, and `variants`. Use `split_note` to record occlusion-fill instructions. Left and right are from the character's own perspective. Set `clip_children` on sclera parts and point each iris's `clip_to` to its matching sclera. The template is a starting point; adjust part count to match the design and target motion.

## 2. Split Transparent Parts Against the Master

```powershell
python core/portrait_pipeline.py plan --task-dir $task
```

Inspect `stage0/split_jobs.json`, which lists the master or face crop reference, target filename, master bounding box, and prompt for every part. Open `raw_crops/ref_face_orig.png` to verify both eyes, mouth, and chin are inside the reference crop. If the crop box is off, re-crop from the master and record the re-insertion coordinates. Always keep local refinements locked to the approved master's pixels. Aligned clay or semantic segmentation guides can help resolve tricky occlusions.

- **Body and clothing**: Extract torso, hair, sleeves/hands, front skirt, and accessories that move independently. Fill connecting surfaces hidden at rest that may appear during motion.
- **Head and face**: Keep skin tone, shading, and contour on `face_base`; separate left/right sclera, iris, lashes, brows, and mouth. Place closed-eye and open-mouth artwork in `variants`. Preserve eye corners, mouth corners, and jaw landmarks.
- **Generation and re-insertion**: Follow the generation workflow agreed with the user. Visually inspect every returned PNG for clean alpha; register any shifted or auto-scaled outputs, and re-insert local crops via `core/portrait_tools.py paste-crop` using the recorded box. Write full-canvas RGBA PNGs into `<task>/layers/`. After creating or updating irises, run `core/align_face_parts.py --task-dir <task>` and verify both eyes.

## 3. Recomposite Against the Master Before Opening the Workbench

```powershell
# Substitute the left, top, right, bottom master pixel coordinates of the finished region
python core/portrait_pipeline.py region --task-dir $task --box $x1 $y1 $x2 $y2
python core/portrait_pipeline.py layers --task-dir $task
```

Check the most failure-prone area first (such as half-closed eyelids or fingers overlapping a sleeve). Inspect `qa/region_*.png` comparing master, local recomposite, and diff. Once the full body is split, inspect `qa/qa_diff_sheet.png` and `qa/face_diff.png`, focusing on eye shapes, mouth corners, jawline, hair silhouettes, fingers, and collar seams. Static recomposition applies blueprint `z_index`, base parts, and iris clipping; all declared expression variants must also have valid dimensions and alpha.

Fix local offsets by revisiting the crop box and paste coordinates; fix occlusion mistakes in blueprint `z_index`; fix white halos by cleaning alpha edges and painting under-seams. Pay special attention to small facial features that whole-image PSNR can mask.

## 4. Import into the Web Workbench, Rig, and Paint Weights

```powershell
python core/portrait_pipeline.py build --task-dir $task
```

`build` produces `export/parts`, `rig.json`, and `mesh_rig.json` with initial bones, meshes, and weights. Tasks under `tasks/` are discovered automatically by the Asset Library. Select your character and open **Portrait**. Re-running `build` on unchanged inputs preserves existing tuning; back up `export/` before rebuilding from revised artwork.

1. Open **Parts Gallery** to verify all parts. Switch to **Edit Bones**, enable the **Bones** overlay, and confirm root, pelvis, neck, shoulders, and accessory roots sit at true pivots in Full view; drag handles to refine.
2. Switch to **Paint Weights**, select an unlocked skinned part and bone, and view the weight heatmap. Use **Add**, **Subtract**, and **Smooth** brushes to shape transitions. Face base and eyes are driven by face deformation rules; test weight painting on torso, long hair, skirts, or tails.
3. Return to **Preview** to test motion. Turn the head in all four directions while watching sclera, jaw, and collar; toggle **Lip Sync** to check lip movement; drag hair tips, skirt hems, or accessories and release to observe spring-back in both Bust and Full framing. Fix exposed gaps by inpainting seams, wrong rotation centers by moving bone pivots, and stiffness or unintended pull by repainting weights.
4. Click **Save Tuning**, refresh, reopen the character, and verify your changes persisted. Include recomposition comparisons, workbench preview notes, save paths, and any visible defects in your handoff.

## 5. Inspect Head Turns, Expressions, and Performances

Open **Face Deform** → **Head Turn**. Start centered, then turn left/right and pitch up/down. Pause at an angle and toggle **Full Head Turn** to inspect how cheeks, hairline, ear accessories, and back hair follow. Center pose should match the original artwork's proportions. Whale Girl uses ±18° yaw and ±12° pitch; adjust limits to match each character's painted seam coverage.

- Close each eye independently, then layer gaze, smile, and mouth open. If an iris leaks outside the eye, verify its `clip_to` sclera. For local shape tweaks, add a layer under **Custom Layers**, pick region and driver, and adjust the 3×3 grid, checking both zero and extreme drive values.
- In **Mesh & Weights**, compare an alpha-contour mesh against the original. Lock already-painted bones first, choose **Transfer Existing Weights** or **Auto-Bind Along Mesh**, and open **Compare Motion** → **Jump to Min-Area Frame**. Fix flips, squashing, or joint gaps by refining topology, pivots, and local weights.
- Back in **Quick Perform**, test at least a wink, a bow, and a look back. Chain actions in **Action Sequence** to verify transitions and hair/cloth spring-back. Apply, click **Save Tuning**, and reload to verify.

## 6. Optional HD Textures and Occlusion Underlays

Check the master canvas, part `bounds`, PNG pixel dimensions, and framing first. Canvas, pivots, bones, skinning, and base textures remain in master pixel units; HD textures have independent pixel density sharing the same UVs. Simply upscaling base crops will not restore clipped irises, closed-lash arcs, or inner-mouth detail—prefer native high-res crops or redrawn features. Paint irises as full circles/ovals clipped by the sclera, and draw closed lashes at the closed position.

**For new splits**, pass `--preserve-hd` to `paste-crop` and `build` (also supported on standalone `pack-rig`). Re-inserted crops must share the framing of the selected box in `raw_crops/crop_meta.json`:

```powershell
python core/portrait_tools.py paste-crop --task-dir "<task_dir>" --crop-img "<high_res_face_layer.png>" --box-key face_box --out "<task_dir>/layers/eye_L_iris.png" --preserve-hd
python core/portrait_pipeline.py build --task-dir "<task_dir>" --preserve-hd
```

Standard layers stay in `layers/`, while native crops and registration metadata live in `layers/.hd/`. Modifying a 1× layer invalidates its HD registration and requires re-pasting. You can also set `"preserve_hd": true` in the blueprint. Both rig files keep `file` and `variants` pointing to 1× textures while adding `hd_file` and `hd_variants`.

**Upgrading an already-rigged character**: Copy to a new task folder and verify matching filenames and `bounds`. Place registered RGBA PNGs in `<task_dir>/native/` without re-cropping:

| Example file | Dimension requirement | Purpose |
| --- | --- | --- |
| `eye_L_iris.png` | Matches exported name; larger width & height with identical aspect ratio | Per-part HD texture |
| `eye_L_lashes_closed.png`, `mouth_open.png` | Matches variant filename, sharing open/closed crop framing | Replace individual variants |
| `back_hair_underlay.png` | Part filename + `_underlay`, exact 1× exported dimensions | Paint exposed seams while keeping gaps between hair strands transparent |

```powershell
python core/portrait_detail.py "<task_dir>"
python core/portrait_readiness.py --task-dir "<task_dir>"
```

The importer validates dimensions and filenames, copies matched textures into `export/parts/detail/`, and updates both rig references without recalculating meshes or painted weights. Underlays apply to unclipped `lbs` parts, share the part's deformed mesh, and draw behind the full character.

**Workbench verification**: Reopen the portrait and open **Face Deform**. Pause the demo at a fixed pose and toggle **HD Textures** and **Underlays** separately. Check the loaded count, max scale, and fallback notices in the status bar. Both settings are independent of Legacy / Layered Deform, undoable, and saved to `character_overrides.hd_textures` and `occlusion_underlays`. Portraits and Cutscenes share the renderer; Godot still uses standard 1× textures.

## 7. Reproducible Motion Audits

Run from the repository root. Reports are written to a fresh temp folder without altering saved tuning. The occlusion audit requires Chrome/Edge (or `L2D_CHROME` pointing to Chromium); `playwright-core` is included in frontend devDependencies.

```powershell
$report = New-Item -Type Directory -Path (Join-Path $env:TEMP ([guid]::NewGuid().ToString()))
$asset = (Resolve-Path tasks/whale).Path
npm --prefix workbench/web run audit:face -- $asset "$report/face.json"
npm --prefix workbench/web run audit:head -- $asset "$report/head.json"
npm --prefix workbench/web run audit:portrait -- $asset "$report/motion.json"
npm --prefix workbench/web run audit:mesh -- $asset "$report/mesh.json"
npm --prefix workbench/web run audit:occlusion -- $asset "$report/occlusion.json"
```

The face audit uses the active alpha contour. The occlusion audit inspects WebGL2 composites near the cheeks, neck, and shoulders for newly formed enclosed openings, separating fully transparent gaps from back-hair-only gaps. Use `summary` to jump to representative frames and inspect them visually.

## Optional Extensions

- For complex occlusions, run `guides` to generate the six-map perception manifest and `structure` to validate the generated maps and offline lighting; the core pipeline operates directly on the master and crops.
- When integrating into Godot, run `poses` to verify Godot's 6-pose render against `rig.json`. Validate web `mesh_rig.json` and in-engine Godot outputs separately.
