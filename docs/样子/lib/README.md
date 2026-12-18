# 离线样子页临时第三方资源

本目录仅用于离线预览样子页（如 `../0.7-草图纸.html`），尚未接入桌面端正式依赖。正式进入开发阶段时，若决定随包分发，将统一归入桌面端并补记根目录 `THIRD_PARTY_NOTICES.md`。

## JS 底层库
| 库 | 版本 | 许可 | 上游仓库 | 文件 |
|---|---|---|---|---|
| `roughjs` | `4.6.6` | MIT | https://github.com/pshihn/rough | `rough.js`、`rough.LICENSE` |
| `perfect-freehand` | `1.2.3` | MIT | https://github.com/steveruizok/perfect-freehand | `perfect-freehand.js`、`perfect-freehand.LICENSE` |

说明：`perfect-freehand.js` 由官方 `dist/cjs/index.js`（v1.2.3）包装为无依赖 IIFE 经典脚本，挂出 `window.PerfectFreehand`，以便用户直接通过 `file://` 双击打开离线样子页预览，不受本地模块 CORS 限制。

## 对比字体与试作图标（仅离线样子页）
| 资源 | 说明 | 大小 |
|---|---|---|
| `fonts/Excalifont-Regular.woff2` | Excalidraw 英数手写字体（SIL OFL 1.1） | ~51 KB |
| `fonts/Xiaolai.ttf` | 小赖字体 `Xiaolai-Regular.ttf` v3.126（SIL OFL 1.1，Excalidraw 同系中文手写体，与系统已有悠哉字体对比；体积较大，是否打进正式安装包待定） | ~21.2 MB |
| `sketch-icon.png` | 乙款「折角草图纸 + 小笔」试作图标（256×256 透明底 PNG） | — |
| `cursor-pinch-open.png` / `cursor-pinch-closed.png` | 圆胖绘本风侧面「拿捏」手势两态鼠标光标（「准备捏 / 捏住了」，32×32 透明底 PNG） | ~2.1 KB |
| `cursor-pinch-open-lg.png` / `cursor-pinch-closed-lg.png` | 圆胖绘本风侧面「拿捏」手势两态放大检视图（128×128 透明底 PNG） | ~14 KB |
