<a name="top"></a>

**简体中文** · [English](README.en.md)　｜　[如何接入你的 AI](#agent) · [下载与安装](#start) · [如何更新](#updates) · [开源](#develop)

<img src="docs/showcase/notepair/banner-zh.webp" width="100%" alt="NotePair · 有熊。聊着聊着，手账就写好了。">

<h2 align="center">换个 AI，也能接着昨天那一页往下写。</h2>

<picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/showcase/notepair/still-zh.webp"><img src="docs/showcase/notepair/travel-zh.gif" width="100%" alt="左边和 Codex 聊周末旅行，右边 NotePair 收到灯塔插画和行程，桌面多了一张行李清单。"></picture>

<p align="center"><strong>AI 可以换，工具可以变，你的积累始终归你。</strong></p>

<p align="center"><strong>免费下载单机版　<a href="https://cnb.cool/BearDouDou/NotePair/-/releases/download/v0.7.2/NotePair-0.7.2-Setup.exe">国内</a> · <a href="https://github.com/BearDouDou/NotePair/releases/download/v0.7.2/NotePair-0.7.2-Setup.exe">海外</a></strong>　｜　<a href="#host">官方自部署版</a> · <a href="#agent">如何接入你的 AI</a></p>

<p align="center"><sub>0.7.2 · Windows x64 · 开源 · 本地保存 · 离线可用</sub></p>

**NotePair 是一本让你自己的 AI 直接读写的手账。**

和 AI 聊旅行，它帮你画好行程、贴上行李清单。<br>
和 AI 聊工作，它帮你整理待办、画出流程图。<br>
换一个 AI，它也能翻开你过去的记录，接着上次的想法往下走。

<sub>动图用虚构资料模拟操作。AI 助手需能运行本机命令。下载版功能见<a href="https://github.com/BearDouDou/NotePair/releases/latest">发行说明</a>。</sub>

<a name="sea"></a>

## 出发前有了行程，回来后有了故事

> 捡了块薄荷色的海玻璃。帮我画页手账，照片贴在画旁边。

<picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/showcase/notepair/sea-zh.webp"><img src="docs/showcase/notepair/sea-zh.gif" width="100%" alt="Codex 在涂鸦板画下灯塔和夕阳，接着把两张照片分别贴在面板上。"></picture>

画留在涂鸦板上。灯塔和帆船是面板上两张独立的相纸，想挪到哪儿都行。

<a name="wall"></a>

## 照片太多？让 AI 帮你贴标签

> 给这 4 张照片加标签，先给我看看。

<picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/showcase/notepair/wall-zh.webp"><img src="docs/showcase/notepair/wall-zh.gif" width="100%" alt="AI 预览四张相纸，你确认后再加上海边和有熊标签。选中海边，留下灯塔和帆船。"></picture>

AI 把灯塔和帆船归到「海边」，把两张小熊图归到「有熊」。你点头后才写入标签，原来的备注都留着。下次想找那艘帆船，点一下「海边」。

<a name="pocket"></a>

## 想起一件小事，从有熊口袋里抽张纸

单击桌面上的有熊，把露出的纸角拖出来。清单留在桌面，做完一件勾一件。便签可以折成半透明的一行，鼠标移上去就能看清。点纸角的小熊，就能收回今天的手账。

<picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/showcase/notepair/pocket-zh.webp"><img src="docs/showcase/notepair/pocket-zh.gif" width="100%" alt="左边的蓝色便利贴折成一行半透明的窄条，鼠标移上去变清晰，点方框还原。右边从有熊口袋拖出黄色清单，勾掉第一项。"></picture>

<a name="tomorrow"></a>

## 今天没做完的事，明天接着做

> 帮我记一张便利贴，提醒我把海报终稿发给印厂。设成自动带到明天。

<img src="docs/showcase/notepair/carry-zh.webp" width="100%" alt="4 月 18 日给送印便签开启自动带到明天，4 月 19 日手账里出现同一项。">

也可以自己在「⋯」里选「自动带到明天」。每天带过去的是整张贴，想停的时候，在当天那张贴上选「不用带到明天」。

<a name="kb"></a>

## 换一个 AI，还能接着上次的灵感往下画

> 帮我找找手账里那个等末班车的故事。

<picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/showcase/notepair/kb-zh.webp"><img src="docs/showcase/notepair/kb-zh.gif" width="100%" alt="AI 查阅知识库，找回 12 月 18 日的《末班车站》，再把路灯下的两个人画进跨年海报。"></picture>

「你在等哪路？」「等你呀。」12 月 18 日写下的两句话，三天后成了跨年海报。给想留下的记录加星，配置整理模型后，AI 会按主题整理成知识库。换个助手，也能沿着来源找回原文。

<a name="agent"></a>

## 如何接入你的 AI

先打开 NotePair。把安装目录里的 `resources/app/cli/guide.md` 发给能运行本机命令的可信 AI 助手，再复制下面这段话。无需先在 NotePair 里配置整理模型。

```text
请先阅读 NotePair 操作指南。只用熊 CLI 连接正在运行的 NotePair。
先运行 status 检查连接，不读手账，不试写。如果有多个版本在运行，先问我选哪个。
```

看到 `ok: true` 后，可以试试「帮我把刚才聊的旅行计划写进今天的手账」。这会实际写入手账。

[AI 操作指南](desktop/cli/guide.md) · [命令参考](desktop/cli/reference.md) · [使用手册](#handbook)

<details>
<summary>安装 Skill（筹备中）</summary>

计划把连接步骤和常用操作打包成 Skill。正式推出前，先用上面的提示词和操作指南即可。

</details>

<sub>同一 Windows 账号下能读取资料目录的程序可以使用熊 CLI。请只授权可信的助手。它读取的资料会进入对话上下文。</sub>

<details>
<summary>用 PowerShell 检查连接、写便签或注册短命令</summary>

在单机版或自部署客户端的安装目录打开 PowerShell。自部署用户先启动主机，登录客户端。运行下面这条只读命令，收到 `ok: true` 就连上了。若安装目录里没有 `resources\node.exe`，用本机 Node.js 24 的 `node` 替换命令开头的 `.\resources\node.exe`。

```powershell
.\resources\node.exe .\resources\app\cli\doubear.cjs status
```

确认目标后，如果想在今天的手账里**实际新建一张便利贴**，再运行这一条。

```powershell
.\resources\node.exe .\resources\app\cli\doubear.cjs jot '明早核对清单。'
```

### 可选的本机短命令

在源码目录使用 Node.js 24 和 npm，确认全局命令目录已加入 PATH。用 `Get-Command doubear,notepair -ErrorAction SilentlyContinue` 检查重名。两个名称都空闲时，在仓库根目录运行 `npm install -g --offline --ignore-scripts --install-links .\desktop\cli`，之后可用 `doubear status` 或 `notepair status`。源码更新后重装这份本地副本，移除用 `npm uninstall -g notepair-local-cli`。

</details>

<details>
<summary>想让 NotePair 自动整理手账？</summary>

单机版面板右上角点「配置 AI」，按提示填写接口地址、密钥和模型名。每日整理和知识库共用这个模型，以后可以从「我的 AI」里切换或关闭。

</details>

<a name="handbook"></a>

## 想跟着做一遍？

双击有熊打开面板，点右上角「使用手册」。在「指挥 AI」里选「从知识库找灵感」，重看末班车的故事。想自己试试？切到「自己动手」，点右边任一步，就能单独回看那个动作。

<a name="start"></a>

## 你的手账，由你自己保管

**单机版把手账、照片和知识库存在这台电脑。自部署版把它们存在你自己的主机上。**

单机版无需注册，断网也能写。可以用本地模型整理手账。选云端模型时，待整理的内容会发给该服务商。让自己的 AI 查阅手账时，它读到的资料也会进入对话。

<img src="docs/showcase/notepair/data-zh.webp" width="100%" alt="单机记录或自部署同步，按需选择整理模型。">

| 怎么选 | 官方单机版 | 官方自部署版 |
| --- | --- | --- |
| 适合 | 一台电脑，装好就写 | 多台电脑共用手账 |
| 存放 | 本机 | 自己的主机 |
| 国内下载 · 腾讯 CNB | [单机安装包](https://cnb.cool/BearDouDou/NotePair/-/releases/download/v0.7.2/NotePair-0.7.2-Setup.exe) | [主机 ZIP](https://cnb.cool/BearDouDou/NotePair/-/releases/download/v0.7.2/NotePair-0.7.2-Host.zip) 和[客户端](https://cnb.cool/BearDouDou/NotePair/-/releases/download/v0.7.2/NotePair-0.7.2-Client.exe) |
| 海外下载 · GitHub | [单机安装包](https://github.com/BearDouDou/NotePair/releases/download/v0.7.2/NotePair-0.7.2-Setup.exe) | [主机 ZIP](https://github.com/BearDouDou/NotePair/releases/download/v0.7.2/NotePair-0.7.2-Host.zip) 和[客户端](https://github.com/BearDouDou/NotePair/releases/download/v0.7.2/NotePair-0.7.2-Client.exe) |
| 如何更新 | 点小包裹立即更新，也可等电脑空闲时自动安装 | 管理员确认每次主机升级，客户端自动跟随 |

[发行说明](https://github.com/BearDouDou/NotePair/releases/latest) · 0.7.2 校验表（[国内](https://cnb.cool/BearDouDou/NotePair/-/releases/download/v0.7.2/SHA256SUMS.txt) · [海外](https://github.com/BearDouDou/NotePair/releases/download/v0.7.2/SHA256SUMS.txt)） · [从旧版升级](#updates)

**第一次用，一台电脑只需下载单机安装包。** 核对校验值后双击安装，不用另装 Node.js。打开 NotePair，双击桌面上的有熊，就能写第一张便利贴。

<details>
<summary>怎样核对下载的文件？</summary>

Windows 安装包没有发布者签名。在下载目录打开 PowerShell，运行下面的命令。

```powershell
Get-FileHash .\NotePair-0.7.2-Setup.exe -Algorithm SHA256
```

自部署版分别换成 `NotePair-0.7.2-Host.zip` 和 `NotePair-0.7.2-Client.exe`。把每个结果和同一版本 `SHA256SUMS.txt` 里对应文件的值比较，不一致就不要安装。签名更新清单 `NotePair-update.json` 由程序读取，无需手动下载。

</details>

<a name="host"></a>

## 官方自部署版

选一台电脑当主机，就能在多台电脑上写同一本手账。下载同一版本的主机 ZIP 和客户端，分别核对校验值，无需自己编译。

[国内主机 ZIP](https://cnb.cool/BearDouDou/NotePair/-/releases/download/v0.7.2/NotePair-0.7.2-Host.zip) · [国内客户端](https://cnb.cool/BearDouDou/NotePair/-/releases/download/v0.7.2/NotePair-0.7.2-Client.exe)　｜　[海外主机 ZIP](https://github.com/BearDouDou/NotePair/releases/download/v0.7.2/NotePair-0.7.2-Host.zip) · [海外客户端](https://github.com/BearDouDou/NotePair/releases/download/v0.7.2/NotePair-0.7.2-Client.exe)

1. 在主机上完整解压 ZIP，双击 `Start.bat`，保持窗口打开。在这台电脑上打开[管理页](http://127.0.0.1:16831/admin)，设置管理密码。需要 AI 整理时，由管理员配置模型。
2. 在同一台电脑安装客户端，使用默认地址连接。首次点「注册」创建手账账号，它和管理密码分开。
3. 要让其他电脑连接，先按 Ctrl+C 停服，再用 `Start-LAN.bat` 启动。在其他电脑安装客户端，填入窗口显示的局域网地址。管理页仍限主机本机访问。HTTP 未加密且开放注册，只在可信内网使用，切勿暴露到公网。

主机默认把手账保存在 `%LOCALAPPDATA%\DouBearHost\journal`。客户端会保留缓存和未同步的草稿。单机版和自部署版的数据独立，切换版本不会自动搬迁手账。[完整部署说明](scripts/public-host/使用说明.md)

<a name="updates"></a>

## 以后怎么更新？

**已经在用 0.7.1？** 无需手动下载安装包。单机版保持运行，自部署版先由管理员确认升级。这次下载仍在后台进行。升级完成后，打开面板右上角的「来信」，就能在顶栏看到桌面版本号。

**从 v0.6.0 等未支持自动更新的旧版升级，请先备份，再手动升级一次。**

<details>
<summary>第一次从旧版升级</summary>

- **单机版**　从托盘退出应用，完整备份 `%LOCALAPPDATA%\DouBearSolo`。用新版单机安装包覆盖原安装目录，无需卸载。备份里有个人记录和模型配置，请妥善保管。
- **自部署版**　等客户端同步完，在主机管理页备份。确认备份完成后按 Ctrl+C 停服，把新版主机解压到新文件夹，用原 Windows 账号启动。确认手账无误后，在每台电脑上手动安装配套客户端。

</details>

**0.7 · 寄到你手边**

- **单机版**　在运行时联网检查新版，后台下载并校验，空闲时保存、备份并安装。断网照常写，联网后再检查。右键托盘图标，可关闭「自动安装官方新版」。
- **自部署版**　主机发现新版后，管理员在主机本机的管理页点一次「升级到…」。主机完成备份、升级和启动检查后，客户端会在空闲时跟随。离线电脑下次连回主机时补更。

**装好 0.7.2 后，下次更新就能收到小包裹。** 有熊脚边和面板顶栏都会出现包裹，下面的铅笔线显示下载进度。包裹亮起后，点一下就能安装。你也可以接着写，等电脑空闲时自动更新。

<sub>从 0.7.1 起，单机版和新版主机启动器会从 GitHub 和腾讯 CNB 查新。0.7.0 的主机启动器即使升级了主机服务，仍只查 GitHub。要同时使用两个来源，请按[主机说明](scripts/public-host/使用说明.md)更换启动器。</sub>

<sub>桌面收纳盒操作的是真实文件，删除前请核对选中项。</sub>

<a name="develop"></a>

## 参与开源与反馈

可以从源码打包自己的版本。自编译版默认不跟随官方更新。自己打包单机版时，还能让它只跟随自己的本机构建。欢迎把改进分享回来。反馈时请附上版本和复现步骤，用虚构内容截图，隐去个人信息和密钥。

[源码运行与打包](docs/开发与打包.md) · [反馈问题](https://github.com/BearDouDou/NotePair/issues) · [参与贡献](CONTRIBUTING.md)

### 什么时候需要说明来源

代码采用 [Apache-2.0](LICENSE)。分发时请保留适用的许可和[来源声明](NOTICE)，标明修改。NotePair、有熊与原创美术另见[品牌与美术条款](ARTWORK.md)。另见[第三方声明](THIRD_PARTY_NOTICES.md)。

<p align="center"><strong>免费下载单机版　<a href="https://cnb.cool/BearDouDou/NotePair/-/releases/download/v0.7.2/NotePair-0.7.2-Setup.exe">国内</a> · <a href="https://github.com/BearDouDou/NotePair/releases/download/v0.7.2/NotePair-0.7.2-Setup.exe">海外</a></strong>　｜　<a href="#top">回到页首</a></p>
