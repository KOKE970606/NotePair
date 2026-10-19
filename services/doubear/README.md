# doubear 服务层

当前已换为自有 SQLite，运行 `node src/server.ts`，不启动思源。最新相纸实现见 `docs/相纸实现与验收-2026-10-19.md`；下文 M1/M2 的思源接口与块属性是早期实施记录，不再是当前日记存储路径。

经思源接口读写当天日记；一天只有一张「今日归档」；原稿永不删除。M1 只做这一层，界面在后面的里程碑。

## 跑起来

```powershell
# 仓库根目录。首次或重装时用它：装思源、建测试空间、生成令牌、起内核、冒烟
powershell -ExecutionPolicy Bypass -File scripts\bootstrap.ps1

# 以后只起内核
powershell -ExecutionPolicy Bypass -File scripts\bootstrap.ps1 -SkipInstall
```

- 思源内核无界面跑在 `127.0.0.1:6806`，不要开 GUI 抢同一个工作空间。
- 数据根 `%USERPROFILE%\DouBear`（`-Root` 可改）：`siyuan/` 工作空间、`config/doubear.toml`（含令牌，**不进 Git**）、`events/`、`model-calls/`、`logs/`。
- 需要 Node >= 22.6；服务层直接跑 TypeScript，不装依赖。

## 命令

```powershell
node src/cli.ts status                                  # 内核版本、今天文档、相位、卡片数、原稿、图片位置
node src/cli.ts save --text "今天想做：…"                # 写/改原稿
node src/cli.ts start                                   # 上班：先收掉没结束的上一天，再开今天
node src/cli.ts clockout                                # 下班：有总结就建/更新唯一卡，没有就留在待完成
node src/cli.ts clockout --summary "…" --carry "…"       # 没有模型时用手写总结走完整下班（不是模型编的）
node src/cli.ts overtime                                # 加班：只对“今天已下班、未跨日”有效
node src/cli.ts recover                                 # 补算一次：错过的午夜、中断的归档、待完成的总结
node src/cli.ts serve --interval 15000                  # 常驻，定时补算（进程关掉就停）
node src/cli.ts image --file ..\..\assets\art\town-v1\frame-daisy.png
node src/cli.ts placements                              # 图片引用与位置
```

所有命令都支持 `--now "2026-10-19 00:00:05"` 覆盖时钟，用来复现午夜和跨日。
`DOUBEAR_NOTEBOOK="某库名"` 可以把操作挪到另一个库（演示和自测用，默认 `DouBear`）。

## 自验

```powershell
node --test test/m1.test.ts     # 11 项，需要内核在跑；内核不在会自动 skip 集成项
node src/selftest.ts capture    # 记录当天原稿 + 图片位置
# 重启内核
node src/selftest.ts compare    # 重启后逐项比对
```

## 竖屏页（M3）

```powershell
node src/server.ts                 # 默认 http://127.0.0.1:6820（DOUBEAR_WEB_PORT 可改）
```

- 上方小镇占位，下方纸页独立滚动；页面本身不动（`overflow:hidden` + 纸页 `overflow-y:auto`）。
- 纸页是无四角、可无限重复的浅横线（`assets/art/town-v1/journal-paper-rule-tile.svg`），日期只在起首出现一次。
- 正文写进当天原稿：输入停顿 700ms、失焦、切后台、关页都会保存；刷新后按文档读回。
- 今天已归档（相位 `done`）时页面只读，弹一条提示；要看别的日子用 `?date=2026-10-19`。
- 原稿按纯文本段落存：空行分段，段内单换行保留；`- `、`#` 不会被当成列表或标题（走 dom 写入，不经过 markdown 解析）。
- 还没有：小镇照片、五态切换、图片拖入摆放、相框（都在 M4/M5）。

## 五态与仓库（M4）

页面按当天相位显示，五个状态共用同一张纸：

| 相位 | 页面 | 小镇 |
|---|---|---|
| `not_started` / 无文档 | 只有日期行和一枚可点的贴纸「一起上班吧」 | 小屋无牌 |
| `working` | 日期行 + 正文，可写 | 小屋前有「下班」，仓库可点 |
| `clocking_out` | 点下班后 1.1 秒的搬运过渡（占位） | — |
| `done` | 纸页留白：休息贴纸、到次日 00:00 倒计时、贴纸下方「加班」 | 小屋无牌 |
| `clockout_pending` | 同上，多一行「总结待完成」；加班同样可用 | 小屋无牌 |

- **加班**认“今天这篇文档”，不认会话指针：今天已归档（`done`）或总结待完成（`clockout_pending`）都能取回原稿继续写；指针丢了也不影响。跨日（今天没有文档、指针停在更早那天）会被拒。取回后再下班更新同一天同一张卡（`created:false`，版本 +1）。
- **看别的日子**（`?date=`）点上班或保存正文，只改那一天的文档，**不写今天的会话指针**；回到今天，加班照常。写指针的地方只有一处（`saveFromDoc`），它自己判断“是不是今天”。收掉过去某天之后指针会清空，不会停在昨天。
- **页面服务自己跑定时补算**：每 15 秒（`DOUBEAR_TICK_MS` 可改）检查一次，启动时先补一次；只开着页面、不跑 `cli serve`，午夜照样自动下班；页面每 15 秒对一次相位，变了就切过去。
- **没配模型时不反复重试**：`clockout_pending` 停在待完成，不再每轮空转（配了模型才会重试）。
- **会话指针按笔记本分文件**：`state/session-<notebook>.json`；两个页面服务跑不同库时互不抢指针。
- **仓库**：点建筑才开历史；列表按日期倒序，点一条看那天的「今日归档」正文（总结 + 待续项）。主画面不放列表。
- **没有模型时**：下班落在 `clockout_pending`，原稿保留、不造卡、纸页留白并标「总结待完成」；配好模型后同一个动作会真正生成/更新卡片。
- 目前小镇、熊、贴纸全是占位；正式素材在 M5 换。

## 素材、图片与开场（M5 / M6）

- **小镇**：未上班 / 上班中用 `town-closed.png`，已下班 / 待完成用 `town-barn-open.png`，切换是 0.55s 淡入淡出；高度 `min(46vh, 66.67vw)`，宽度决定高度，窗口变宽等比放大，纸页仍在下面单独滚动。
- **熊**：五个透明姿态按相位换（start / pencil / walk / carry-card / rest），高度约为小镇的 16%，不会跟小屋一样大。
- **下班牌**：`clockout-sign.png`，宽约小屋，牌子和门口是同一块可点区域；未上班、已下班隐藏。
- **纸页**：仍是 `journal-paper-rule-tile.svg`，字落在横线之间；字体霞鹜文楷。
- **图片**：拖进纸页 → 服务保存原文件到自有数据根 `data/assets/`，摆放写入 SQLite `images` 表。随机套三种相纸之一，默认正放。点图才出现款式、胶带位置/数量、缩放、角度、无框、删除菜单，宽高还可用三个控制点分别调整。
- **大小与角度**：`custom-doubear-size`（70/85/100/120/140/170，默认 100）、`custom-doubear-rot`（每次 +15°）。框和照片包在同一个 `.photo__rot` 里一起转；**让位按旋转后的外接矩形算**（`w·|cos|+h·|sin|` × `w·|sin|+h·|cos|`），所以字让开的是转完之后框的外沿，不会钻到框角下面。图在正文外绝对定位，只按外沿高度把字挤到上下。GIF 与静态图走同一个 `<img>` 分支。
- **相纸**：底纸 `paper-base.png` 真正九宫格（源四边 96px，角块显示 16px），照片/文字/装饰独立。照片 `contain` 完整等比显示，初始照片最大 248×390px，相纸最大约 280×480px。日期和八字单行标注用霞鹜文楷真实输入，14–20px，保存到 `label_date/label_text`；独立尺寸和胶带保存到 `width/height/tape_layout/tape_count`。旧库自动补列。
- **位置**：小镇按底图 1536×1024 对齐；熊高度 18%、在路中间偏下；下班牌 19% 宽、贴在小屋门口，牌与门口同一热区；仓库热区盖在左侧仓库上。
- **搬运**：1.15s 的短过渡，熊抱着卡走向仓库，不做逐帧。
- **上班开场**：第一次上班时在当天原稿开头写一次三段 `今天想做：` / `嘱咐：` / `提醒：`，全部可编辑；没有模型不编句子，昨天的待续项原文放进嘱咐；写 `custom-doubear-opened=1` 防重复。



## 管理页与晚间总结（2026-10-19）

- 管理页：`http://127.0.0.1:6820/admin`（演示库在 6821），和小镇分开；服务只绑 `127.0.0.1`，小镇上不加入口。
- 第一次打开只能设密码；数据根 `config/password.json` 只存盐和哈希。登录状态只在内存，重启要重新登录；改密码在登录后。
- 网关：兼容接口（OpenAI 风格）或模拟。地址、密钥、测试连接、获取模型列表；密钥存数据根 `config/models.json`，页面上打码，再保存留空表示不改。
- 模型只注册已有业务：这一版只有「晚间总结」一行（模型、温度、最大输出、超时）。没有高频、中频占位。
- 提示词默认稿在 `prompts/daily-summary.md`；管理页改完写到数据根 `config/prompt-daily-summary.md`，默认稿不动。
- 没配好或调用失败：下班仍是 `clockout_pending`，原稿保留，不新造卡。成功后一天仍只有一张「今日归档」，再下班是更新；纸页上不展示总结。
- 每次调用记 `model-calls/年/月/年-月-日.jsonl`；管理页能看失败记录和按业务汇总的次数、成败、耗时、token。
- 自验：`node --test test/m3.test.ts`（假 fetch，不联网）。


## 库（D19：换库之后）

日记正文不再走思源。服务启动、读写、下班、加班、午夜、仓库都只读这一个库：

- 库文件：数据根 data/doubear.sqlite（Node 自带 
ode:sqlite，没有 npm 依赖）。
- 图片：数据根 data/assets/，页面通过 /asset/<文件名> 读。
- 表 days：date（主键，一天一条）、phase、draft、marks（勾选/标题在文本前缀里，马克笔范围存这里）、summary、carry、card_version、opened、时间戳。
- 表 images：id、date、sset、x/y、size、ot、rame、ord（叠放顺序，拖一下取 max+1）。
- 卡片永远只有一张：card_version 第一次为 1，之后原地更新 +1。
- 会话指针 state/session-doubear.json 只是缓存；丢了从 days 里 phase in (working, clocking_out, clockout_pending) 重建。
- 旧的思源页是测试数据，没有导入。思源进程关掉，服务照常跑。
## 约定（M1 落地的底层）

- **一天一篇**：`/YYYY/MM/YYYY-MM-DD`，由思源按路径建。
- **唯一卡**：「今日归档」标题 + 总结 + 待续项两段；卡片块 id 记在当天文档属性上；有就更新、没有才建。
- **相位**：`custom-doubear-phase`（`not_started` / `working` / `clocking_out` / `clockout_pending` / `done`）写在当天文档属性里，删掉 DouBear 自己的索引也能读出来。
- **原稿**：一个正文块，id 记在文档属性 `custom-doubear-draft`；`updateBlock` 会清掉块自身的自定义属性（实测），所以不靠块上的标记。
- **失败语义**：模型未配置或抛错 → 相位 `clockout_pending`，原稿留着，不建卡、不假装成功。
- **写入通道**：只有思源 HTTP API，不碰 `.sy`。

## 午夜、恢复、加班（M2）

- **午夜自动下班**：上班中跨过本地 00:00，下一次 `tick` 会把当天（旧日期）收掉：先保住原稿，再建卡，相位 `done`；**不会**替新的一天建文档。
- **补算**：`recover` / `serve` 每次都先看“有没有没结束的一天”。电脑休眠、进程被杀、关机错过午夜，重启后一次 `recover` 就补齐。
- **中断续做**：`clocking_out` 相位说明上次归档中途崩了，`tick` 会重跑同一次归档，卡片仍只有一张。
- **指针可丢**：`state/session.json` 只是缓存；删掉后按最近 45 天逐天读文档属性重建，不依赖思源的 `temp/` 索引（SQL 刚写完会查不到，已踩过）。
- **加班**：只对“今天已下班、还没跨日”有效；取回原稿继续写，再下班更新同一张卡（版本 +1）。跨日后再调用会被拒。
- **常驻**：`serve` 只是定时 `tick`；进程关掉就停，没有系统服务、没有自启。

