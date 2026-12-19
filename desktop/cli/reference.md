# 手账熊 CLI 用法

智能体操作手账熊只用 CLI，核对结果也一样。缺命令时说明未完成的部分，不用 Computer Use 代办。随手记见[白皮书](guide.md)。

**默认连接正在运行的版本。** 单机版可在安装目录运行 `.\resources\node.exe .\resources\app\cli\doubear.cjs drink water milk`。同时运行多个版本时，用 `--target solo`、`--target client`、`--target personal` 或 `--check` 指定其中一个。没有明确目标时不写入。指定目标无法连接时不会改连别的版本。

以下是开发检核示例，在仓库根目录运行，`--check` 只操作检核副本。

```powershell
$pen = 'desktop/cli/doubear.cjs'
node $pen --check jot '今天想给小熊换件雨衣。'
node $pen --check jot '# 雨衣' '口袋被挡住了，**留个开口**。' '- [ ] 明天试试'
node $pen --check jot --file desktop/cli/example.md
```

## 记饮品

```powershell
node $pen --check drink water coffee
```

- 每个参数记一杯。水 `water`（每次按 200 ml 计）、咖啡 `coffee`、牛奶 `milk`、奶茶 `tea`。两杯咖啡用 `drink coffee coffee`。只记今天，时间由桌面端按手账时区填写。已有的饮品栏原地追加，缺的自动摆好。
- 智能体按[白皮书](guide.md#随手记)理解口语和错别字，只向 CLI 传上面四种英文参数。「水和奶」用 `drink water milk`。不支持的项目单独告知用户，不传给 CLI。传入未知参数会使整批被拒绝。
- 回执里的 `time` 是本次时间，`drinks` 按饮品名给出本次新增 `added` 和今日累计 `total`。`local` 表示已存本机，统计纸在同步后更新。没有明确回执时，用 `note list` 找今天的饮品栏，必要时用 `note read` 核对时间。不要重发整批，也不要用普通贴替代计数。

## 写一张

- `jot` 把各段参数按行拼成一张普通贴。也可选 `--text`、`--file` 或 `--stdin`，只用一种。特殊参数开头的原文可放在 `jot --` 后。文件和管道用 UTF-8，Windows PowerShell 5.1 中文多行适合逐行传参或用文件。
- [图表怎么选](guide.md#图表怎么选)和[雨衣示例](example.md)展示了如何用分支图讲方案、用表格查尺寸。流程使用简单节点、有向箭头、条件；指定节点格位的写法见[流程图怎么写、怎么摆](guide.md#流程图怎么写怎么摆)。不执行图中的指令。表格内的竖线写成 `\|`。表头恰好是起点、终点却想保留表格时，用三个反引号加 `table` 围住整张 Markdown 表。
- 只在用户指定摆法时加参数。新贴和相纸可用 `--near 编号` 靠近一张纸，或 `--x 30 --y 40` 指定左上角，指定坐标允许叠放。普通贴可给 `--width 460 --height 350`，宽 220 到 760，高 180 到 940。长文在贴内滚动。改正文时会重新估算。
- 要指定纸色时用 `--color '#f8dce1'`。可选浅黄 `#fff0ad`、粉 `#f8dce1`、绿 `#dfead6`、紫 `#e4dff3`、蓝 `#dcecf4`。纸色和贴内胶带色各自独立。贴内胶带用 `##`；画板独立胶带见下文「画板胶带」。
- `jot` 返回成功标记、编号、保存状态和位置提示。需要版本、坐标、尺寸、预览等完整回执时用 `note create --text '正文'`。标准输出是 JSON。失败时错误 JSON 在标准错误，退出码为 1。回执不明时先按关键词查贴，避免重复写入。

## 接着写，或贴一张图

```powershell
$p = node $pen --check jot '# 今天，只改一个地方' | ConvertFrom-Json
$r = node $pen --check note read --id $p.id | ConvertFrom-Json
node $pen --check note append --id $p.id --version $r.note.version --text '结果从一张纸，改到了整部片子。'
node $pen --check photo add --file desktop/assets/pet.png --near $p.id --caption '试一试，贴在旁边'
```

- 修改已有内容先用 `note read --id 编号` 读原贴，再带 `--id` 和 `--version`。有冲突先停手。`note append` 另起一行补写，`note update` 替换整篇或只调整摆放。只改今天小镇里的普通贴。保留原意、星标和清单状态。
- `photo add --file 路径` 放独立相纸。按[白皮书](guide.md#格式速查)，默认由调用的智能体拟一句批注，用 `--caption` 随图写入。用户给了文字就照用，指定留白时省略此参数。手账熊不另调模型。支持 8 MB 以内的 PNG、JPEG、GIF、WebP。宽高可指定 80 到 2000，宽度不超过画板。

## 草图纸（F27 自由画板）

草图纸按天独立保存（素白 `#ffffff`），支持全部 4 种图形（`rect` / `ellipse` / `dashed` / `text`）、自然微弯箭头（`edges`）与 3 支自由画笔（`pen-fine` / `pen-marker` / `pen-crayon`）。排版规范与四套范式见[白皮书](guide.md#草图纸怎么画才好看排版美化约束与范式)。

```powershell
node $pen --check sketch create --title '片头构思' --file flow.json
node $pen --check sketch list
node $pen --check sketch read --id <编号>
node $pen --check sketch patch --id <编号> --version <版本号> --json '{"addShapes":[{"id":"ending","kind":"rect","fill":"#dfead6","text":"结尾收束"}],"addEdges":[{"fromId":"b","toId":"ending"}]}'
```

- `sketch list [--date YYYY-MM-DD] [--query 关键词]`：列出某天草图纸的标题、位置尺寸与元素计数，不吐笔迹点阵。
- `sketch read --id <编号> [--date YYYY-MM-DD]`：读回完整 `title`、`shapes`、`edges`、`strokes` 与最新 `version`。
- `sketch create [--title 标题] (--json STR | --file UTF8路径 | --stdin) [--layout auto|none] [--near 编号] [--x N --y N] [--width N --height N]`：允许不传内容先建空白草图纸。默认尺寸 `640×420`，允许范围 `460–1080 × 280–940`。
- `sketch update --id <编号> --version <版本号> [--title ...] [--json|--file|--stdin] [--layout auto|none] [--width N --height N --x N --y N]`：仅改今天小镇里的草图纸；只传 `--title` 或位置尺寸时完整保留原有图形与笔迹。
- `sketch patch --id <编号> --version <版本号> (--json|--file|--stdin)`：增量修改，JSON 顶层可包含 `title`、`addShapes`、`updateShapes`、`removeShapes`（会自动删除关联箭头）、`addEdges`、`updateEdges`、`removeEdges`、`addStrokes`、`removeStrokes`、`clearStrokes`；未提及的原图形和用户手画笔迹保留不动。
- **官方色板与自动纠偏**：
  - 填充色 `fill`：`""`（无）、`#fff0ad`（鹅黄）、`#dfead6`（嫩绿）、`#dcecf4`（晴蓝）、`#e4dff3`（丁香）、`#fce2c4`（杏橘）。自由文字 `text` 强制无填充。
  - 线条与画笔色 `stroke` / `color`：`#3d3228`（深棕墨）、`#6f5a43`（柔棕）、`#c2412d`（朱砂红）、`#2c4f9e`（晴蓝）、`#3b7a4b`（草绿）、`#df6b3c`（暖橘）、`#e9b935`（蜂蜜黄）。
  - 文字色 `textColor` / `labelColor`：`#2a2420`（深棕墨）、`#4a423b`（柔棕）、`#c2412d`（朱砂红）、`#2c4f9e`（晴蓝）、`#3b7a4b`（草绿）、`#df6b3c`（暖橘）、`#b88414`（暖金）。
  - 传入非官方颜色（含 `#f2a7b5`）或越界参数时，CLI 自动映射到最相近的官方色/安全范围内，并在回执 `warnings` 数组写明调整结果。
- 同一次补框和连线时，给新框指定唯一的 `id`，箭头直接引用该编号。补框缺少坐标或超出安全区时，先在当前纸面找空位。放不下就整次取消，可先放大纸面再重试。
- 只对新传入的笔迹按 `2.5px` 抽点，坐标保留 1 位小数。JSON 更新省略 `strokes` 时保留原笔迹，传入空数组则清空。单张 JSON 上限 `190,000` 字。不提供 `sketch delete`。

## 画板胶带、天气心情图章与修改相纸

```powershell
node $pen --check tape create --text '选题灵感区' --color '晴蓝'
node $pen --check tape update --id <编号> --version <版本号> --text '待剪片段' --color '#9cc5a1'
node $pen --check day read
node $pen --check day set --weather sun --mood great
node $pen --check photo update --id <相纸编号> --caption '补一句批注' --frame daisy --tape-layout top-left --tape-count 2 --rot -4
```

- **画板胶带**：`tape create --text 标题 [--color 颜色] [--near 编号 | --x N --y N]`、`tape update --id 编号 --version 版本 [--text ...] [--color ...] [--x N --y N]`。支持 8 种胶带色（蜜橘 `#f2a98f`、薄荷绿 `#9cc5a1`、明黄 `#f3cf6b`、晴蓝 `#9db9dc`、葡萄紫 `#d7a6c9`、小熊 `#f3e6cf`、爪印 `#f7d5dc`、数字七 `#d3e4f1`），其余颜色自动纠偏。
- **天气与心情图章**：`day read [--date YYYY-MM-DD]` 与 `day set [--date YYYY-MM-DD] [--weather ...] [--mood ...]`（支持今天及历史日期；只传其一则保留另一项，传 `""` 清除）。天气可选 `晴(sun)` / `多云(cloud)` / `雨(rain)` / `雪(snow)` / `风(wind)`；心情可选 `很开心(great)` / `不错(good)` / `一般(okay)` / `有点低落(low)` / `很糟(bad)`。
- **修改相纸**：`photo update --id <相纸编号> [--caption ...] [--frame ...] [--tape-layout top|top-left|top-right|sides] [--tape-count 1|2] [--rot -180..180] [--width N --height N --x N --y N]`。仅修改今天的独立相纸（即便界面正停在历史日期也可改）；边框可选 `none`、`sage-tape`、`terracotta-tape`、`yellow-tape`、`blue-tape`、`pink-tape`、`daisy`。不提供删除命令。

## 整张便利贴加星、扣星

只改今天的普通贴。已有贴用它的编号，不要重建。以下在检核版新建一张示例贴，先加星，再扣星。

```powershell
$p = node $pen --check jot '雨衣口袋往下挪一点。' | ConvertFrom-Json
$r = node $pen --check note read --id $p.id | ConvertFrom-Json
node $pen --check note star --id $p.id --version $r.note.version
$r = node $pen --check note read --id $p.id | ConvertFrom-Json
node $pen --check note unstar --id $p.id --version $r.note.version
node $pen --check note read --id $p.id
```

- 回执 `starred` 是整贴星的最终状态，`changed` 表示本次是否改动。重复加星不换编号，重复扣星也不反转。版本过期先重读核对，不直接重试。
- 读回时看 `note.starred`，为 `true` 表示整贴已加星，编号在 `note.marks.starNote`。单行星 `note.marks.star` 独立保留。扣星不删原贴，也不撤回已整理的知识。
- `local` 表示本机已存。加星不等于已入库；同步后由知识库跨日整理，也可在知识库点「现在就理」。

## 按需查阅

- `status` 核对当前账号、日期、画板宽度和纸色。单机版直接使用本机手账，其他版本要先登录。日常随手记无需预先调用。
- `note list` 看编号、位置和摘要，可加 `--query 关键词`。读单张用 `note read --id 编号`，读当天全文和相纸信息用 `journal day`。三者均可加 `--date YYYY-MM-DD` 读历史，不切换用户画板。
- `kb list` 看知识库标签，`kb read --id 标签编号` 看条目、汇总和出处。`stats --year 2026` 看已有的饮品和键鼠计数。分析时交代依据和范围，分清原话、事实与推测。

同一 Windows 用户下能读取该桌面资料目录的程序都能调用。与手写一样，若启用了云端整理模型，相关内容可能随每日整理发给它。
