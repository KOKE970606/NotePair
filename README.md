**简体中文** · [English](README.en.md)　｜　**[下载 Windows 单机版](https://github.com/BearDouDou/NotePair/releases/latest/download/DouBear-Solo-win-x64.exe)** · [安装与校验](#安装与校验) · [熊 CLI](#接入熊-cli) · [自部署](#自部署)

![NotePair · 你随手记，有熊帮你理。](docs/showcase/notepair/cover-zh.webp)

**NotePair 是一款以手账为入口的 AI 个人知识管理工具。** 在 Windows 桌面上随手写便签、贴照片，也能让自己的 AI 读写手账。

## 让自己的 AI 读写手账

用 [熊 CLI](desktop/cli/guide.md) 接入能运行本机命令的智能体，请它记待办、查历史，或把讨论里的步骤画成流程图。

![请自己的 AI 整理会议记录，在涂鸦板上画出交稿流程图](docs/showcase/notepair/ai-zh.webp)

## 把手账按主题整理成知识库

给想保留的记录加星。配好模型后，AI 会按主题汇总，点来源就能回到那天的原文。

![按主题查看知识库汇总，沿来源回到原文](docs/showcase/notepair/kb-zh.webp)

## 从桌面抽一张便利贴

单击桌面上的有熊，按住口袋里露出的纸角拖到桌面，随手记下想法或待办清单。点纸张右上角的有熊，就能把它收回今天的手账。

![从有熊口袋抽出便利贴，在桌面上边做边勾](docs/showcase/notepair/desktop-zh.webp)

## 让文字、涂鸦和照片自由排版

在涂鸦板选「日记回顾」模板，改文字、挪位置，再把照片贴在旁边。打开照片墙，按日期或标签翻看原图。

![涂鸦板上的日记回顾模板和海边相纸](docs/showcase/notepair/layout-zh.webp)

## 回顾一天，把待办带到今天

从月历翻回过去的一天，打开整理盒查看每日整理。在「还挂着的」黄便签上点「⋯」再选「带到今天」，整张清单就会变成今天的一张新贴。

![从每日整理卡回顾当天的记录和未完成的待办](docs/showcase/notepair/daily-zh.webp)

## 选择手账的存放方式和整理模型

单机版把手账存在这台电脑，自部署版让多台电脑连到自己的主机。断网也能用单机版写手账，想让 AI 整理时再选本地模型或云端服务。

![单机记录或自部署同步，自选模型，按需开启 AI 整理](docs/showcase/notepair/data-zh.webp)

## 安装与校验

[Windows x64 单机版](https://github.com/BearDouDou/NotePair/releases/latest/download/DouBear-Solo-win-x64.exe) · [SHA-256 校验值](https://github.com/BearDouDou/NotePair/releases/latest/download/SHA256SUMS.txt) · [全部下载与版本说明](https://github.com/BearDouDou/NotePair/releases/latest)

**本页图文以 `main` 分支为准。** 公开版 v0.6.0 已有 CLI，仍叫「手账熊 / DouBear」。界面语言、模板和可用命令等可能与这里不同，请以下载页对应版本的说明为准。文件名、数据目录和命令沿用 DouBear。

1. 公开版 Windows 安装包未签名。先在下载目录打开 PowerShell，运行 `Get-FileHash .\DouBear-Solo-win-x64.exe -Algorithm SHA256`，与同一版本 `SHA256SUMS.txt` 中的对应行核对。不一致请停下。
2. 安装单机版，无需注册或另装 Node.js。双击有熊打开面板，右上角「配置 AI」可填写接口地址、密钥和模型名。以后从「我的 AI」修改或关闭。
3. 升级前退出有熊，备份整个 `%LOCALAPPDATA%\DouBearSolo`，再用新单机版覆盖原目录。请妥善保管备份，里面有个人记录和模型配置。

每日整理和知识库共用一个模型。**选用云端服务时，待整理的内容会发给所选服务商。** 桌面收纳盒操作的是真实文件，删除前请核对选中项。

## 接入熊 CLI

[白皮书与排版示例](desktop/cli/guide.md) · [命令参考](desktop/cli/reference.md)

你的日记和知识库就是一份个人资料库。换个 AI，也能请它找出原话和日期，把新想法写成新贴，或贴上本机的参考图。使用 CLI 无需在 NotePair 里配置整理模型。

先打开支持 CLI 的版本，把安装目录里的 `resources/app/cli/guide.md` 交给信任的智能体。第一次可以这样说。

> 请只用熊 CLI 连接正在运行的 NotePair。先运行一次 status，只检查连接，不读手账，不试写。如果有多个版本在运行，先问我选哪个。

自己检查时，在单机版安装目录打开 PowerShell，运行下面这条只读命令。收到 `ok: true` 才算连上。自部署客户端要保持主机运行并登录，用本机 Node.js 24 的 `node` 替换 `.\resources\node.exe`。

```powershell
.\resources\node.exe .\resources\app\cli\doubear.cjs status
```

确认目标后，如果想在今天的手账里**实际新建一张便利贴**，再运行这一条。

```powershell
.\resources\node.exe .\resources\app\cli\doubear.cjs jot '明早核对清单。'
```

同一 Windows 账号下能读取资料目录的程序可以使用 CLI。AI 读到的内容会进入它的对话上下文。请只授权可信的智能体，并让它通过 CLI 操作和核对结果。

### 可选的本机短命令

在源码目录使用 Node.js 24 和 npm，确认全局命令目录已加入 PATH。用 `Get-Command doubear,notepair -ErrorAction SilentlyContinue` 检查重名。两个名称都空闲时，在仓库根目录运行 `npm install -g --offline --ignore-scripts --install-links .\desktop\cli`，之后可用 `doubear status` 或 `notepair status`。源码更新后重装这份本地副本，移除用 `npm uninstall -g notepair-local-cli`。

## 自部署

1. 下载[主机 ZIP](https://github.com/BearDouDou/NotePair/releases/latest/download/DouBear-Host-win-x64.zip) 和[自部署客户端](https://github.com/BearDouDou/NotePair/releases/latest/download/DouBear-Client-win-x64.exe)，分别核对校验值。完整解压主机包，双击 `Start.bat`，保持窗口打开。
2. 在主机上打开[管理页](http://127.0.0.1:16831/admin)，设置管理密码。整理模型由管理员配置。安装客户端，同机可用默认地址，首次点「注册」创建独立的手账账号。
3. 跨电脑时，先按 Ctrl+C 停服，再用 `Start-LAN.bat`，在客户端填窗口显示的地址。管理页仍限主机本机访问。HTTP 未加密且开放注册，只在可信内网使用，切勿暴露到公网。

主机数据默认保存在 `%LOCALAPPDATA%\DouBearHost\journal`，与单机版分开。升级前在管理页备份，停服后更换主机包，并升级配套客户端。[部署说明](scripts/public-host/使用说明.md)

## 反馈与贡献

[提交问题或建议](https://github.com/BearDouDou/NotePair/issues) · [从源码运行和打包](docs/开发与打包.md) · [贡献说明](CONTRIBUTING.md)

欢迎附上版本、复现步骤和用虚构数据截取的画面。请勿公开密钥、真实日记、照片或数据目录。

### 什么时候需要说明来源

- **代码**采用 [Apache-2.0](LICENSE)。个人修改无需公开。分发源码或程序时随附许可全文，保留适用的版权与[来源声明](NOTICE)，在改动过的文件中标明修改。
- **品牌、角色和原创美术**适用[美术条款](ARTWORK.md)。非商业分享含原画的程序、截图或演示时请标明出处。修改版还须保留条款，说明非官方身份和改动。美术商用须另获书面许可。
- **第三方材料**遵循[各自的许可](THIRD_PARTY_NOTICES.md)。设计稿、参考图和内部文档不因代码开源而自动获得代码许可。
