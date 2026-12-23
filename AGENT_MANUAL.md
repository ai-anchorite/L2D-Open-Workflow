# Agent 制作手册

简体中文 · [English](AGENT_MANUAL.en.md)

先与使用者确定母图版本、动作或镜头目标。建立独立任务目录，保存批准的母图为 original_clean.png 。对齐、质检和回贴均使用这张图的像素坐标。下列命令均从仓库根目录执行。新任务先运行 core/init_task.py，参数为 --input 原图路径、--asset-id 英文标识、--recipe recipe_a、recipe_b 或 recipe_c。命令返回新目录。

## 生成和拆图

用支持参考图和透明 PNG 的图像工具逐层生成，或直接用图像编辑器按原图精确分层。每次引用母图或从母图裁出的局部。保持比例、镜头、画布与光向。若需去除生成噪点，先清理并确认新母图再拆。每层保存为同画布 PNG。可见部位保留母图边缘，在下层补画运动后露出的接缝。透明区逐层检查 Alpha，白底残边可用 core/rig_tools.py clean 或局部修补。用户要求分阶段确认时，展示当前部位及叠回结果。

## A · 可动立绘

按 [详细流程](RECIPE_A_WORKFLOW.md) 从原图分析、拆件、重合成、绑定、刷权重走到动作复查。示例 tasks/whale 含 22 个常态部件与 3 个表情替换图。在资产库打开鲸鱼娘，观察闭眼时虹膜遮挡、说话的唇角与鲸尾的拖动回弹。在「面部变形」中试转头、左右眼开合及自定义变形层，在「网格与权重」中比较动作前后的网格。应用到角色并保存，重新打开核对。重建前另存任务副本。

## B · 骨骼动画

主案例 tasks/goblin 含 12 个运动部件、13 根骨骼。双腿的大腿、小腿、靴子独立成链，腿链挂在固定根骨上。骨盆、躯干、头和双臂承担蓄力和挥击。打开骨骼台选 attack，在 0.34 秒查看蓄力，在 0.46–0.53 秒查看挥击与随挥，再播放到收招。检查棍头轨迹和肩肘连接。再切换 sweep，比较 0.42–0.71 秒间同一套骨骼的腰高横挥。侧视刚性分件能保持握点与棍长，观察沿景深挥过时还需要哪些透视姿势。随包提供可继续编辑的 rig_project.json 和运行所需的部件。需要透明图集和逐帧 PNG 时，从骨骼台导出。

钟摆练习的 blueprint.json 给出了部件文件、绘制顺序、所属骨骼和父子关系。新资产按实际关节绘制重叠区，父骨排在子骨之前。先叠回母图，再由重叠区或指定地标定位关节。复制示例到新任务后，以下命令中的目录换为新任务目录。

```sh
python core/qa_verify.py --task-dir tasks/pendulum --all-transparent --order frame.png bob.png
python core/rig_tools.py pack --task-dir tasks/pendulum --blueprint tasks/pendulum/blueprint.json
python core/rig_project_builder.py --task-dir tasks/pendulum
```

pack 输出 skeleton_spec.json 和 qa/b01_joint_overlap.png。检查转动后连接处是否完整。最后一条命令会生成初始动画并覆盖 rig_project.json。试玩随包动作时直接打开工作台，重建练习请使用副本。随包钟摆带有已调好的摆动轨道，可直接在工作台打开。选中 Swing，调整旋转关键帧，播放并保存。需要游戏资产时从面板导出 Godot 场景或序列帧，复查导出图集的帧数和关节位置。

木棍哥布林 · 权重与拉伸位于 tasks/goblin_skin。打开骨骼台，选 stretch_check 和 Elbow。在动画模式点「骨骼拉伸」，拖动靠手腕的骨尖；再次点击可回到之前的工具。开启「自动关键帧（Auto-Key）」可边拖边记录，选中时间线上的菱形后按 Delete 删帧，Ctrl+Z 撤销，Ctrl+S 保存。在绑定模式可选前臂部件和骨骼刷权重。检查拉伸峰值时手腕与棍身一起移动、棍长保持、后脚站稳。

## C · 2.5D 场景

先确认母图，然后从远到近确定遮挡关系。海崖城堡示例依次为海岸天空、庭院、拱窗卧室、水晶灯、帷幔大床。远景铺满画面，窗洞内置为透明，前景移开时露出的背景补全。将各层写入 layers/，照 tasks/castle/scene_config.json 填写文件名、深度 z、镜头关键帧、时长和帧率。

```sh
python core/qa_verify.py --task-dir tasks/castle
python core/bake_25d_video.py --config tasks/castle/scene_config.json
```

打开 qa/qa_diff_sheet.png 检查静态复原，再从工作台打开城堡，播放并拖动时间轴检查运动极值处的窗棂、床柱、庭院边缘。通过后保存镜头。视频位于 export/，需要 Theora 时给烘焙命令加 --ogv。挂载可动演员时可在工作台选择立绘和实时录制。

## 交付

记录任务目录、母图版本、实际交付的层数、通过的检查与仍可见的瑕疵。打开保存后的资产再次验证。网页预览、导出文件和游戏运行时分别验收。
