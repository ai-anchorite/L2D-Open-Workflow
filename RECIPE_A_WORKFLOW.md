# Recipe A · 从角色原图到可动立绘

简体中文 · [English](RECIPE_A_WORKFLOW.en.md)

**交付终点：角色在网页工作台里能按预期活动，调好的骨骼和权重保存后重新打开仍然生效。** Agent 依次读图、拆层、叠图核对、导入工作台、调骨刷权重、试玩并保存。若某批零件还原不了原画，就在该批修正。用户要求逐步交互时，在约定的视觉节点展示实图。

以下 PowerShell 命令从项目根目录执行，使用 Python 3.11+ 和 requirements.txt 中的依赖。

## 1. 读原图，列出要动的部位

先看用户确认的原始立绘和AGENT_MANUAL.md 的透明边缘、单跳拆件、五官对齐与绑定规范。记下目标动作，例如转头时刘海压住哪只眼、说话时上唇应固定在哪里、抬手时会露出哪块袖口。用这些动作决定拆多少层，分别统计常态部件和互斥的闭眼、张嘴等替换图。

```powershell
$meta = python core/init_task.py --input $source --recipe recipe_a --asset-id $assetId | ConvertFrom-Json
$task = $meta.task_dir
python core/portrait_pipeline.py prepare --task-dir $task
```

将 $source 设为原图路径，$assetId 设为本角色的英文标识。接手已有任务直接设置 $task；继续使用已确认的 original_clean.png。GPT 原画洗图按主手册 或用户对当前任务的明确约定执行。

首次建蓝图时把 stage0/blueprint.example.json 复制为任务根目录的 rig_blueprint.json。按本图增删部件，逐项确定 id、source_file、z_index、parent、variants。可用 split_note 记录遮挡补画要求。左右按角色自身。眼白设 clip_children，虹膜的 clip_to 指向同侧眼白。模板只是起点，层数随角色和动作确定。

## 2. 直接按原图拆透明部件

```powershell
python core/portrait_pipeline.py plan --task-dir $task
```

查看 stage0/split_jobs.json。它逐件列出母图或头脸裁图、目标文件、母图坐标框和提示词。打开 raw_crops/ref_face_orig.png，确认两眼、嘴和下颌都在参考图中。裁框不合适时从母图重新取框并记录回贴坐标。局部精拆始终回到已确认母图的像素。已有且对齐的白模、语义图可辅助判断遮挡。

- **身体和衣物**：先提取躯干、头发、袖与手、前裙、附件等需独立运动的部分。补齐静止时被盖住、活动后可能露出的连接面。
- **头脸**：脸底保留肤色、明暗与轮廓；左右眼白、虹膜、睫线、眉和嘴独立。闭眼与张嘴归入对应部件的 variants。保持眼角、嘴角和下颌地标。
- **生成与回贴**：沿用主手册约定的生成方式。打开每张实际返回图，确认部件和透明背景；生成器移位或自动放大时先配准，局部图再用 core/portrait_tools.py 的 paste-crop 按记录坐标回贴。把与母图同画布的 RGBA 文件写入任务的 layers/。首次完成或重做虹膜后用 core/align_face_parts.py --task-dir 校准并检查两眼结果。

## 3. 先叠回原画，再进工作台

```powershell
# 变量填当前角色已拆齐区域在母图上的左、上、右、下像素坐标
python core/portrait_pipeline.py region --task-dir $task --box $x1 $y1 $x2 $y2
python core/portrait_pipeline.py layers --task-dir $task
```

先看最容易失真的一处，如半垂眼或手指压衣袖。打开 qa/region_*.png 对照原图、局部重合成和差异。全身拆完后打开 qa/qa_diff_sheet.png 与 qa/face_diff.png，重点看眼形、嘴角、下颌、发丝轮廓、手指与衣领接缝。静止叠图使用蓝图 z_index、常态部件和虹膜裁剪；所有声明的表情替换图也要有正确尺寸和有效像素。

局部偏移回到该件的裁框和回贴坐标；遮挡错位检查蓝图层序；边缘露白检查透明边缘和接缝补画。Agent 对重合成视觉还原负责，尤其要查看整图平均分容易掩盖的小五官。

## 4. 导入网页工作台，完成绑定和刷权重

```powershell
python core/portrait_pipeline.py build --task-dir $task
.\Start-L2D-Workbench.cmd
```

build 生成 export/parts、rig.json 和带初始骨骼、网格、权重的 mesh_rig.json。项目 tasks/ 下的任务由资产库自动发现。在资产库选择**本次角色**，打开**对白立绘**。相同输入再次 build 会保留已有调校。若确需从修订过的原画或部件重建，先把 export 改名存为版本备份。

1. 打开**拆件图鉴**核对部件。切换**拖骨编辑**，打开骨骼显示，在全身视图确认根骨、骨盆、颈部、肩部与附件根部落在实际支点；拖动相应骨柄微调。
2. 切换**权重涂刷**，选中可蒙皮且未锁定的部件和对应骨骼，看权重热图。用增加、减去、平滑三种笔刷调出过渡。脸底与眼睛等按面部变形规则驱动；练习或验证笔刷时选躯干、长发、衣摆等蒙皮部件。
3. 回到**交互预览**看动作。转头并向四个方向看，观察眼白、下颌和领口；打开说话口型看唇线；拖动发梢、衣摆或独有附件，再松手观察回弹。分别在半身和全身构图查看。关节断开先查补画，整件绕错位置先调骨柄，局部僵硬或串动再刷权重。
4. 点击**保存调校**，刷新、重新打开同一角色，复查刚调过的动作。交付时给出重合成对照、实际工作台预览和保存位置，并说明仍可见的缺陷。

## 5. 检查转头、表情与连续动作

在「面部变形」里切换「头部联动」，让角色先正视，再向两侧转头并抬头、低头。停在同一角度切换「整体转头」，观察脸颊、发际线、耳饰和后发是否贴合。中位应保持原图比例。公开鲸鱼娘的水平范围为 ±18°、俯仰为 ±12°。其他角色要根据各自的补画范围调节角度。

- 逐眼闭合，再叠加视线、微笑和张嘴。虹膜漏出时先核对同侧眼白裁剪。需要局部修形时，在「自定义层」选择部位与驱动，用 3×3 网格调整，在驱动为零和两端时分别核对。
- 在「网格与权重」比较轮廓网格与原网格。锁定已刷好的骨骼，选择迁移原权重或自动绑定，打开「动作对照」检查最小面积帧。出现翻面、压扁或关节裂口时，先检查网格和支点，再局部刷权重。
- 回到「一键表演」，至少试一次单眼眨眼、一次鞠躬和一次侧望回眸。把动作连起来播放，检查衔接帧、头发和衣摆回弹。确认后应用到角色、保存调校并重开。

## 6. 按需导入高清贴图与遮挡补底

先核对母图、部件 `bounds`、PNG 实际尺寸和最终取景。画布、枢轴、骨骼、蒙皮及原贴图保持母图像素单位。高清贴图有独立的像素密度，沿用同一 UV。放大旧图不会补出被切掉的虹膜、闭眼弧线或嘴内细节。应优先使用原生高精裁图或重新绘制的五官。虹膜补成整圆或椭圆，由眼白裁剪。睫线闭合形态需画到合眼位置。对齐瞳孔前后都检查高光和眼角。

**新拆图**　在 `paste-crop` 和 `build` 加 `--preserve-hd`。旧式单独运行 `pack-rig` 时也支持该参数。回贴必须与 `raw_crops/crop_meta.json` 里所选裁框同画幅。以下示例从项目根目录执行，图层名与蓝图保持一致。

```powershell
python core/portrait_tools.py paste-crop --task-dir "<task_dir>" --crop-img "<face_box 对应的高精透明层.png>" --box-key face_box --out "<task_dir>/layers/eye_L_iris.png" --preserve-hd
python core/portrait_pipeline.py build --task-dir "<task_dir>" --preserve-hd
```

普通图层保留在 `layers/`，原生裁图及配准信息在 `layers/.hd/`。回贴、左右拆分和瞳孔对齐使用统一坐标。修改 1× 图层或原生图会使旧配准失效，应重新回贴并检查。蓝图可写 `"preserve_hd": true` 启用构建。两份 rig 的 `file` 和 `variants` 继续指向普通贴图，新增的 `hd_file`、`hd_variants` 独立生效。已有调校的角色请按下节导入。

**升级已绑骨的角色**　先复制到独立任务，核对两份 rig 的原始文件名和 `bounds` 一致。在任务的 `native/` 放置已配准的 RGBA PNG。保持透明留边和同一取景，勿再自动紧裁。以下文件均可选。

| 文件举例 | 尺寸要求 | 用途 |
| --- | --- | --- |
| `eye_L_iris.png` | 与导出同名，宽高同时增加、比例不变 | 单眼独立启用高清 |
| `eye_L_lashes_closed.png`、`mouth_open.png` | 对应原变体文件，沿用开闭共用的裁框 | 可以只替换一个变体 |
| `back_hair_underlay.png` | 原部件文件名加 `_underlay`，宽高与 1× 导出完全一致 | 只画会暴露的接缝，保留发丝之间的透空 |

```powershell
python core/portrait_detail.py "<task_dir>"
python core/portrait_readiness.py --task-dir "<task_dir>"
```

导入器先校验配准尺寸和文件名，再将匹配贴图复制到 `export/parts/detail/`，更新两份 rig 的引用，不重算网格或已刷权重。完整重建后须按新裁框重新核对、挂接。补底用于未被裁剪的 `lbs` 部件，共用该部件变形后的网格，绘制在整个人物后方，网格外的空洞仍需要补画。换装更换主贴图时应单独检查对应选项。若缺口来自前后层顺序、漏拆的手型或实色残片，先修层序或拆件。

**工作台验收**　重新打开对白立绘并进入 **面部变形**。暂停演示，保持同一姿势，分别开关 **高清贴图** 和 **遮挡补底**。检查左上角实际载入数量、最高倍率和回退提示。两种贴图设置与 **旧版 / 分层变形** 独立，应用后可撤销，保存调校后写入 `character_overrides.hd_textures` 和 `occlusion_underlays`。网页 A 和 C 共用渲染器。C 过场按演员投影大小动态分配采样画布，受 GPU 上限和 4 Mi 像素预算约束。Godot 仍使用普通贴图。


## 7. 用可复现的采样复核动作

从仓库根目录执行。示例命令将报告写入全新的临时目录，保留原调校和旧报告。将第二行改成自己的任务目录即可复用。遮挡检查需要已安装的 Chrome 或 Edge，也可将 `L2D_CHROME` 指向 Chromium。前端依赖已包含 `playwright-core`。

```powershell
$report = New-Item -Type Directory -Path (Join-Path $env:TEMP ([guid]::NewGuid().ToString()))
$asset = (Resolve-Path tasks/whale).Path
npm --prefix workbench/web run audit:face -- $asset "$report/face.json"
npm --prefix workbench/web run audit:head -- $asset "$report/head.json"
npm --prefix workbench/web run audit:portrait -- $asset "$report/motion.json"
npm --prefix workbench/web run audit:mesh -- $asset "$report/mesh.json"
npm --prefix workbench/web run audit:occlusion -- $asset "$report/occlusion.json"
```

面部检查使用当前实际选择的透明轮廓。遮挡检查读取 WebGL2 合成结果，在面颊、头颈和肩发附近跟踪新出现的封闭开口，分开列出全透明与仅露后发两类。按 `summary` 找到代表帧，回到该动作时间、角度和画布坐标复核。跨帧可能重复，天然发隙也会入选。检查范围不含连通外轮廓的裂口、颜色不对的实心区域或被挡住的手指。保存实拍对照并单独记录人工判断。

## 按需扩展

- 复杂遮挡可用白模或语义分区作参考。需要完整 Forge 感知分析时运行 guides 生成六图任务清单，再运行 structure 检查已生成的六图并查看离线打光。主线直接使用原图和裁图。
- 明确要求接入 Godot 时再按目标工程要求迁移，poses 可验证 Godot 对 rig.json 的六个姿态。网页调校的 mesh_rig.json 和游戏端效果应分别验证。
