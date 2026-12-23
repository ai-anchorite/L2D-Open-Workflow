# L2D Animation Workbench

[简体中文](README.md) · English

Animate a portrait, rig a cutout character, paint weights, or move a camera through a layered scene in your browser. The Whale Girl, goblin, and seaside castle examples come with editable project files. The web interface is bilingual (English by default, with an **EN / 中文** switcher in the top bar).

## Quick start on Windows

1. Install Python 3.11 or later with **Add Python to PATH** enabled. Use a browser with WebGL2 support.
2. Under **Assets** on the [Releases page](https://github.com/yinxiaosuohun2-code/L2D-Open-Workflow/releases/latest), download `L2D-Open-Workflow-v1.1.1.zip`. Extract the entire archive to a writable folder. This download includes the built web interface. You can open the examples offline without Node.js or pip packages.
3. Double-click **`Start-L2D-Workbench.cmd`** and leave its window open. The launcher opens your browser. Click **打开立绘** on the Whale Girl (鲸鱼娘) card. If port 8790 is in use, the launcher picks a free port. If the browser does not open automatically, copy the full URL printed in the window. Close the window to stop the server.

Run `Start-L2D-Workbench.cmd --check` in the project folder to check Python and the web files. On macOS or Linux, run `python3 workbench/server.py --launch` in the extracted folder.

## Running from source

Git checkouts and GitHub's automatic **Source code** archives need a web build. Install Node.js 22.12+ with npm. The first dependency installation needs internet access. On Windows the launcher attempts this build when the web interface is missing. To build manually, run these commands from the project root.

```sh
npm --prefix workbench/web ci
npm --prefix workbench/web run build
python workbench/server.py --launch
```

For mesh generation, image checks, offline baking and sprite sheet exports, run `python -m pip install -r requirements.txt` in the Python environment used by the workbench. See the [third-party notices](THIRD-PARTY-NOTICES.txt) for the bundled web components.

## A · Animate the Whale Girl portrait

![Portrait workbench with the part list, bone hierarchy and motion controls](docs/images/portrait.png)

Try a wink (眨单眼), a bow (鞠躬), or a look back (侧望回眸) in the **一键表演** bar. Scrub through the motion to check eyelid closure, hair movement, and the joint at the base of the tail. For your own portrait, reassemble the transparent layers over the source image to check their edges before binding bones and painting weights.

### Turn the head and edit expressions

![Whale Girl looking to one side in the face editor, with the head direction pad and follow controls on the right](docs/images/head-turn.png)

1. Open **面部变形** → **头部联动**. Drag the dot or use the arrow keys. Press `Home` to center the head. Whale Girl starts with linked head motion enabled, with ±18° of yaw and ±12° of pitch. Hold a side view and toggle **整体转头** to compare how the face contour, fins, and bangs follow the turn.
2. Open **试表情** to adjust each eyelid, the gaze, and mouth shapes. To fine-tune a smile, go to **自定义层**, click **添加变形层**, and select the mouth region and smile driver. Click **预览驱动** to preview it, then drag points on the 3×3 grid.
3. Click **应用到角色** to apply, then **保存调校** in the main editor to save. To keep the expression and head direction you previewed, check **同时固定当前表情与朝向** before applying.

The **高清贴图** (high-resolution textures) and **遮挡补底** (occlusion underlays) toggles let you compare fine lash detail and areas revealed by a turn at the same pose. Each requires corresponding artwork. Whale Girl uses the original textures, so unassigned options are disabled. When she turns far to the right, a thin white line can sometimes appear on the left edge of the headband. A wink or a side glance can also expose a gap between the hair and shoulder.

### Compare meshes and weights

The portrait and rig editors share **网格与权重**. Select `whale_tail` and choose **透明轮廓 · 关节加密** to follow the alpha contour and add vertices near joints. Transfer existing weights (迁移原权重) or bind along the mesh (沿网格自动绑定). To preserve a bone's painted weights, first select that bone in weight painting mode and click **锁定权重**.

Rotate a bone to preview the result. Open **动作对照** and click **定位最小面积帧** to jump to the frame with the smallest triangle area. Switch between **原始** and **新方案** to compare meshes. Red indicates flipped triangles and yellow indicates compression. Click **应用到部件** to apply to the selected part, then save.

## B · Stretch a bone and keep the grip

![Rig workbench with Elbow selected on the stretch timeline](docs/images/rig.png)

Open the weighted goblin (木棍哥布林 · 权重与拉伸), choose `stretch_check`, and select `Elbow`. The screenshot shows a 1.45× stretch at 0.60 s. In animation mode (动画 K 帧), click **骨骼拉伸** and drag the tip near the wrist along the forearm. Click again to return to the previous tool. Check that the grip follows the wrist, the club keeps its length, and the rear foot stays planted.

Enable **Auto-Key** to record while dragging. Select a diamond and press `Delete` to remove a key, `Ctrl+Z` to undo, and `Ctrl+S` to save. Use setup mode (绑定骨架) to paint forearm weights. The other goblin example includes `idle`, `attack`, `sweep`, and `hit`. The pendulum offers a single-joint exercise.

## C · Move a camera through a layered scene

![Scene workbench showing the depth layers, camera controls and castle preview](docs/images/scene.png)

Scrub the castle timeline and compare the movement of the near curtains, window frame, and distant coastline. The layer depths and camera keys are in the [scene configuration](tasks/castle/scene_config.json). You can also select Whale Girl as the actor to preview a performance in the scene.

## Authoring and development

- Start with the [Agent Authoring Manual](AGENT_MANUAL.en.md) ([中文](AGENT_MANUAL.md)) and the [Portrait Workflow](RECIPE_A_WORKFLOW.en.md) ([中文](RECIPE_A_WORKFLOW.md)). Saving writes to the local task. Copy the task directory before rebuilding an example if you want to keep your edits.
- Video export requires FFmpeg on your PATH. For bone scene and frame export, set `L2D_GODOT_CONSOLE` to your Godot 4.7 executable or make `godot` available on PATH.
- For frontend development, keep the backend on port 8790. In another terminal, run `npm --prefix workbench/web run dev` and open the [development server](http://127.0.0.1:5173). Run `npm --prefix workbench/web test` for the frontend tests.

## Licensing

Code and documentation use the [MIT License](LICENSE). The publisher provides the included example artwork, blueprints, rigs, weights, camera settings, and demo outputs under [CC0 1.0 Universal](LICENSE-ASSETS.txt) to the extent of the rights they hold. Commercial use and adaptation are permitted without attribution. Third-party dependencies retain their own licenses.
