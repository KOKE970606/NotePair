# doubear 服务层（M1）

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

## 约定（M1 已落地的部分）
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

