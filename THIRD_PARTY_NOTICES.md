# NotePair（原手账熊 DouBear）｜第三方声明

第三方组件各自保留原有许可和署名。再分发时，请随实际包含的文件保留相应声明。以下路径以源码仓库根目录为准，桌面安装版的共享资源位于 `resources/assets/`。

## Looseleaf

使用了 [Looseleaf 固定版本](https://github.com/kevintngo/looseleaf/tree/4bdb647940e2fefb3cebb394f3bad25c766a27d2) 的浅色色板、Kevin Sans 样式和字体文件。具体来源见 [目录说明](assets/looseleaf/README.md)。

- 文件包括 `assets/looseleaf/tokens.css` 中的上游色板、`kevin-sans.css`、`KevinSans-Regular.woff2` 和 `KevinSans-Bold.woff2`。
- Copyright (c) 2026 Looseleaf contributors，随附 [MIT 许可全文](assets/looseleaf/LICENSE)。
- 同目录的 NotePair（原手账熊 DouBear）原创图形按 [美术与品牌使用说明](ARTWORK.md) 处理。

## 中文字体

随附的三款中文字体使用 SIL Open Font License 1.1。字体的版权、保留名称和附加许可见各自原文。

| 字体 | 上游 | 随附许可 |
| --- | --- | --- |
| 霞鹜文楷轻便版 | [LXGW WenKai Lite](https://github.com/lxgw/LxgwWenKai-Lite) | [OFL-LXGW-WenKai-Lite.txt](assets/fonts/OFL-LXGW-WenKai-Lite.txt) |
| 霞鹜漫黑 | [LXGW Marker Gothic](https://github.com/lxgw/LxgwMarkerGothic) | [OFL-LXGW-Marker-Gothic.txt](assets/fonts/OFL-LXGW-Marker-Gothic.txt) |
| 悠哉字体 | [Yozai](https://github.com/lxgw/yozai-font) | [OFL-Yozai.txt](assets/fonts/OFL-Yozai.txt) |
| Excalifont | [Excalidraw Excalifont](https://github.com/excalidraw/excalidraw) | SIL OFL 1.1（`assets/fonts/Excalifont-Regular.woff2`） |
| 小赖字体（Xiaolai） | [Xiaolai Font v3.126](https://github.com/lxgw/kose-font) | SIL OFL 1.1（`assets/fonts/Xiaolai-Regular.woff2`） |

## 草图纸手绘组件

- **rough.js (`roughjs@4.6.6`)**：Copyright (c) Preet Shihn，采用 MIT 许可，见 [rough.LICENSE](desktop/vendor/rough.LICENSE)。
- **perfect-freehand (`perfect-freehand@1.2.3`)**：Copyright (c) Steve Ruiz，采用 MIT 许可，见 [perfect-freehand.LICENSE](desktop/vendor/perfect-freehand.LICENSE)。

设计试样目录也保留了[文楷轻便版的许可](docs/visual-concepts/diary-town-v2/font-trial/OFL-LXGW-WenKai-Lite.txt)。

## 桌面程序

[Electron](https://github.com/electron/electron/blob/main/LICENSE) 采用 MIT 许可。随桌面运行时分发的组件请以实际版本附带的 `LICENSE` 和 `LICENSES.chromium.html` 为准。重新打包应保留这些文件。

构建工具 electron-builder 和其余开发依赖按各自许可使用。具体依赖版本见 `desktop/package-lock.json`。若额外分发依赖或运行时，需一并核对相应版本的上游许可。
