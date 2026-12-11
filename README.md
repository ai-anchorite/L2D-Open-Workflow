# L2D 动效工作台

简体中文 · [English](README.en.md)

从一张角色立绘或场景原画制作可动资产。网页工作台提供立绘绑骨与刷权重、骨骼动画时间轴和多层视差镜头。三个主案例分别是鲸鱼娘、木棍哥布林和海崖城堡卧室。钟摆可用于练习单关节绑定。打开哥布林的骨骼台，切换到 attack 播放下劈，或选 sweep 比较腰高横挥测试，也可选择 idle 或 hit。攻击图集和帧清单位于 tasks/goblin/export/spritesheet/。

木棍哥布林 · 权重与拉伸位于 tasks/goblin_skin。打开骨骼台，选 stretch_check 和 Elbow。在动画模式点「骨骼拉伸」，拖动靠手腕的骨尖；再次点击可回到之前的工具。开启「自动关键帧（Auto-Key）」可边拖边记录，选中时间线上的菱形后按 Delete 删帧，Ctrl+Z 撤销，Ctrl+S 保存。在绑定模式可选前臂部件和骨骼刷权重。检查拉伸峰值时手腕与棍身一起移动、棍长保持、后脚站稳。

## 三个案例

### A · 鲸鱼娘可动立绘

<img src="tasks/whale/original_clean.png" alt="鲸鱼娘的全身母图" width="280">

从这张母图拆出面部、头发和鲸尾等部件。制作时先把透明层叠回母图检查轮廓，再导入立绘工作台绑骨、刷权重。播放眨眼和鲸尾摆动时，观察眼睑闭合与尾部接缝。

### B · 木棍哥布林的骨骼拉伸

![哥布林前臂拉伸动作的逐帧对照](tasks/goblin_skin/qa/baked_stretch_check_contact.png)

这是从 Godot 烘焙出的动作帧。沿时间顺序观察手腕与木棍的握点，再对照后脚的位置。想自己调这一段，打开「木棍哥布林 · 权重与拉伸」，选择 stretch_check。

### C · 海崖城堡的视差镜头

![从城堡卧室正面望向庭院与大海](tasks/castle/original_clean.png)

在场景工作台拖动时间轴，对照近处床幔、窗框和远处海岸的相对位移。打开 tasks/castle/scene_config.json 可以查看每层深度和镜头关键帧。

## 本地启动

安装 Python 3.11 或更高版本及 Node.js 22.12 或更高版本。在此目录执行以下命令。首次安装依赖需要联网。

```sh
python -m pip install -r requirements.txt
npm --prefix workbench/web ci
npm --prefix workbench/web run build
python workbench/server.py --host 127.0.0.1 --port 8790
```

浏览器访问 http://127.0.0.1:8790 。打开资产卡片即可试玩。端口被占用时可更换端口并访问相应地址。Windows 用户完成安装与构建后也可运行 Start-L2D-Workbench.cmd。视频导出需要 PATH 中的 FFmpeg。骨骼场景与序列帧导出需要 Godot 4.7，使用 L2D_GODOT_CONSOLE 指定可执行文件，或将 godot 加入 PATH。

## 制作与授权

给接手的 Agent 阅读 [制作手册](AGENT_MANUAL.md)。立绘详细步骤见 [拆层与绑定](RECIPE_A_WORKFLOW.md)。运行中的工作台会保存任务调校和本机质检产物。

代码与文档采用 [MIT](LICENSE)。发布者将 tasks/ 内随包提供的示例图像、蓝图、骨骼、权重、镜头配置和演示产物按 [CC0 1.0 Universal](LICENSE-ASSETS.txt) 提供，允许商用和改编，无需署名。该声明适用于发布者享有的权利。通过 npm 和 pip 安装的第三方软件各自遵循其许可证。

