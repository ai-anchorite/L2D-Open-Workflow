# L2D Animation Workbench

[简体中文](README.md) · English

Turn a layered portrait, a cutout character, or a painted scene into an animated asset. The browser workbench includes bone binding and weight painting, a keyframe timeline, and a 2.5D parallax editor. The three examples below include the source artwork and editable project data.

## A · Animate a portrait

![Portrait workbench with the part list, bone hierarchy and motion controls](docs/images/portrait.png)

The face, hair, and whale tail are separate parts. Reassemble the transparent layers over the source portrait to check their edges before binding bones and painting weights. Preview a blink and a tail swing to inspect eyelid closure and the joint at the base of the tail.

## B · Stretch a bone and keep the grip

![Rig workbench with Elbow selected on the stretch timeline](docs/images/rig.png)

The timeline is paused at 0.60 s with Elbow stretched to 1.45×. Open the weighted goblin example (木棍哥布林 · 权重与拉伸), choose `stretch_check`, and select `Elbow`. In animation mode, click **骨骼拉伸** (bone stretch) and drag the tip near the wrist along the forearm. Click the button again to return to your previous tool. At peak extension, check that the grip follows the wrist, the club retains its length, and the rear foot stays planted.

Enable **Auto-Key** to record while dragging. Select a diamond and press **Delete** to remove one key, **Ctrl+Z** to undo, and **Ctrl+S** to save. Use setup mode to paint forearm weights. The other goblin project includes `attack` and `sweep`; a pendulum offers a smaller, single-joint exercise.

## C · Move a camera through a layered scene

![Scene workbench showing the depth layers, camera controls and castle preview](docs/images/scene.png)

Scrub the castle scene timeline and compare the movement of the near curtains, window frame, and distant coastline. The layer depths and camera keys are in [the scene configuration](tasks/castle/scene_config.json).

## Run locally

Install Python 3.11+ and Node.js 22.12+. From the project root, run the following commands. The first dependency installation needs an internet connection.

```sh
python -m pip install -r requirements.txt
npm --prefix workbench/web ci
npm --prefix workbench/web run build
python workbench/server.py --host 127.0.0.1 --port 8790
```

Open the [local workbench](http://127.0.0.1:8790) and choose an asset card. If that port is occupied, choose a different port in both the command and browser. On Windows you can use `Start-L2D-Workbench.cmd` after installation and build.

Video export requires FFmpeg on your PATH. For bone scene and frame export, set `L2D_GODOT_CONSOLE` to your Godot 4.7 executable or make `godot` available on PATH. The [agent manual](AGENT_MANUAL.md), [portrait workflow](RECIPE_A_WORKFLOW.md), and [release checks](RELEASE_QA.md) are available in Chinese.

## Licensing

Code and documentation use the [MIT License](LICENSE). The publisher provides the included example artwork, blueprints, rigs, weights, camera settings, and demo outputs under [CC0 1.0 Universal](LICENSE-ASSETS.txt) to the extent of the rights they hold. Commercial use and adaptation are permitted without attribution. Third-party dependencies retain their own licenses.
