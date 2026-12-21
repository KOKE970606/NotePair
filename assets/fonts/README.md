# 正文字体

- 文件：`LXGWWenKaiLite-Regular.woff2`
- 引入示例：`font-face.css`
- 来源：[霞鹜文楷轻便版作者仓库](https://github.com/lxgw/LxgwWenKai-Lite)
- 授权：`OFL-LXGW-WenKai-Lite.txt`（SIL Open Font License 1.1），随字体保留。

用于日期、TODO、日记正文、倒计时等**真实文字**。遇到缺字用系统中文字体回退。示意图里的手写字只表达氛围，不作为可编辑正文素材。

## 手账的两种字（2026-11-26 用户选定）

| 文件 | 字体 | 用在 | 来源 | 授权 |
|---|---|---|---|---|
| `LXGWMarkerGothic-Regular.woff2` | 霞鹜漫黑 | 标题、胶带、日期数字、高亮的字 | [lxgw/LxgwMarkerGothic](https://github.com/lxgw/LxgwMarkerGothic) v1.012 | `OFL-LXGW-Marker-Gothic.txt` |
| `Yozai-Regular.woff2` | 悠哉字体 | 便利贴正文（`--ll-reading-font`） | [lxgw/yozai-font](https://github.com/lxgw/yozai-font) v0.868 | `OFL-Yozai.txt` |

三款字体同名 TTF 留在仓库作源文件，完整字库和各自的 OFL 许可随包保留。缺字时回退到霞鹜文楷、再到系统字体。只通过网页字体规则加载，不安装到系统。构建直接复制 WOFF2，无需安装转码工具。

换版时同步检查 font-face.css、网页预载和样式、桌面连接页及 desktop/package.json 清单。导出参数见[图片与包体标准](../../docs/图片与包体-工程标准与验证-2026-12-20.md)。
