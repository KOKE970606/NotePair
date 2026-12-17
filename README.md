<p align="center">
  <a href="https://github.com/BearDouDou/doubear/releases/latest/download/DouBear-01-Day-Share.mp4"><img alt="手账熊 DouBear · 你随手记，我慢慢理。" src="docs/showcase/doubear.jpg" width="100%"></a>
</p>

<p align="center">
  <strong>一只住在 Windows 桌面上的小熊。</strong><br>
  从它的口袋抽张纸，写半句话，贴一张照片。剩下的，晚点再理。
</p>

<p align="center">
  <a href="https://github.com/BearDouDou/doubear/releases/latest/download/DouBear-Solo-win-x64.exe"><strong>下载单机版</strong></a>　·　
  <a href="#和-ai-对话也是在写手账">用 AI 记一笔</a>　·　
  <a href="#手账熊的三支短片">看三支短片</a>　·　
  <a href="#自己搭主机">自己搭主机</a>　·　
  <a href="https://github.com/BearDouDou/doubear/releases/latest">全部下载</a>
</p>

## 和 AI 对话，也是在写手账

**0.6.0 新增本机 CLI。** 和 Codex 聊到一个好点子，顺口说「把刚才那个没选的方案也留着，写上我为什么没选它」。聊完打开手账，今天的画板上就多了一张能接着改的贴。

| 对智能体说 | 打开手账会看到什么 |
| --- | --- |
| 「喝了一杯水和一杯奶，帮我记一下。」 | 水和牛奶各加一杯。 |
| 「把刚才争论的两个方案画成流程图，留下最后拍板的那句话。」 | 一张带流程图的贴，关键句画了重点。 |
| 「翻翻前三天的清单，去掉做完的和今天已有的，剩下的给我一张待办。」 | 一张能逐项勾选的新贴，原来的日记留在原处。 |
| 「把近 30 天的进展画成图，贴在今天的复盘旁边。」 | 能绘图的智能体生成进度图，手账熊把图和复盘放在一起。 |

**第一次用**，打开手账熊，把安装目录里的 `resources/app/cli/guide.md` 交给能在本机读文件、运行命令的智能体。可以直接说「先读这份白皮书。以后我说『熊 CLI』，就用我正在运行的手账熊。只处理我指定的内容。」

智能体理解你的话，手账熊选纸色、算宽高、找空位。全程不用接管鼠标，也不用为随手记在熊里再配一个模型。多个版本同时打开时，指定要用哪一个。

单机版自带运行环境。想亲手试一条，可以在安装目录打开 PowerShell，运行下面这行。

```powershell
.\resources\node.exe .\resources\app\cli\doubear.cjs jot '那条画错的鱼，也值得留。'
```

[白皮书与排版示例](desktop/cli/guide.md) · [命令参考](desktop/cli/reference.md) · [自部署客户端用法](desktop/cli/guide.md#随手记)

同一 Windows 账号下能读取手账熊资料目录的程序可以使用 CLI。请只交给信任的智能体。让它回看日记时，读到的内容会进入该智能体的上下文。

## 手账熊的三支短片

<table>
  <tr>
    <td width="33%" align="center" valign="top">
      <a href="https://github.com/BearDouDou/doubear/releases/latest/download/DouBear-01-Day-Share.mp4"><img src="docs/showcase/day.jpg" alt="从画稿里捧起一只玻璃收纳盒"><br><strong>一个独立开发者的一天</strong></a><br>
      01　·　2:29
    </td>
    <td width="33%" align="center" valign="top">
      <a href="https://github.com/BearDouDou/doubear/releases/latest/download/DouBear-02-Home-Share.mp4"><img src="docs/showcase/home.jpg" alt="柒豆熊从寄到家的纸箱里探出头"><br><strong>把手账熊带回家</strong></a><br>
      02　·　1:24
    </td>
    <td width="33%" align="center" valign="top">
      <a href="https://github.com/BearDouDou/doubear/releases/latest/download/DouBear-03-Yours-Share.mp4"><img src="docs/showcase/yours.jpg" alt="个人改编示意，蓝发女孩抱着一条大肥鱼"><br><strong>做一只只属于你的熊</strong></a><br>
      03　·　2:00
    </td>
  </tr>
</table>

点封面下载 MP4。第一支看创作，第二支跟着装，第三支动手改。

**用手账熊，记录手账熊的诞生。** 早上九点，我写下「收拾桌面」。下班前，桌面上多了一只玻璃收纳盒，手账里留下了它从草图变成真的那一天。

## 先抽一张纸

- **想到就写。** 单击小熊，从口袋拉出一张贴。贴在桌面上，写完点纸上的小熊头，收回今天。
- **照片上也能写。** 双击小熊打开手账小镇，粘贴照片，在相纸上写批注。翻开照片墙，能找到一张草图的前前后后。
- **昨天的事，带回今天。** 从月历翻到那一天，把还想接着做的事拖出来。今天多一张新贴，原来那张还在昨天。
- **留给以后的自己。** 在一句话上标星，让熊搬进知识库。配好模型后，跨日时小熊会整理昨天的纸条。想先看看，随时点「整理到现在」。

## 在自己的电脑上用

**Windows x64**　[单机版安装包](https://github.com/BearDouDou/doubear/releases/latest/download/DouBear-Solo-win-x64.exe)　·　[SHA-256 校验值](https://github.com/BearDouDou/doubear/releases/latest/download/SHA256SUMS.txt)

安装后打开「手账熊 · 单机版」，就能开始记。无需注册、另装 Node.js 或部署主机。断网也能写，手账、照片、备份和设置保存在这台电脑的 `%LOCALAPPDATA%\DouBearSolo`。

想让熊帮你整理，就点小镇右上角的 **「配置 AI」**。选择兼容接口，填入地址、密钥和模型名称，保存一次，每日整理和知识库共用。以后点 **「我的 AI」** 修改或关闭。也可以先选「模拟」体验原稿摘句。

> 使用云端模型时，需要整理的内容会发送给你选择的服务商。希望内容一直留在电脑上，可以不配置 AI，或连接自己运行的本地模型。请妥善保管数据目录，里面有模型配置和个人记录。

## 自己搭主机

想从多台电脑打开同一份手账时，选择自部署版。主机和桌面端也可以放在同一台电脑上。

1. 下载 [主机 ZIP](https://github.com/BearDouDou/doubear/releases/latest/download/DouBear-Host-win-x64.zip)，完整解压，双击 `Start.bat`，让窗口保持打开。
2. 在主机上打开 [管理页](http://127.0.0.1:16831/admin)，设置管理密码。由主机管理员在「模型」里配置整理服务。
3. 安装 [自部署客户端](https://github.com/BearDouDou/doubear/releases/latest/download/DouBear-Client-win-x64.exe)，打开后填自己的主机地址。同机用默认值，首次点「注册」创建手账账号。

跨电脑使用时，在可信局域网里改用 `Start-LAN.bat`。管理页仍只允许主机本机访问。HTTP 未加密，主机开放注册，请勿直接暴露到公网。[查看部署说明](scripts/public-host/使用说明.md)

两个版本的数据分开保存。升级时先备份，退出小熊，下载同一版本类型的新安装包覆盖安装即可。自部署的主机也要更换对应的主机包。桌面收纳盒会操作真实文件，删除前请看清选中了什么。

## 做一只只属于你的熊

你可以保留自己的长期分支。换一枚图标，把常用的小习惯放进抽屉，或者带着自己的想法来聊聊。

[从源码运行和打包](docs/开发与打包.md)　·　[贡献说明](CONTRIBUTING.md)　·　[反馈问题](https://github.com/BearDouDou/doubear/issues)　·　[作者 @BearDouDou](https://github.com/BearDouDou)

**手账熊 DouBear · 柒豆熊**　代码采用 [Apache-2.0](LICENSE)，保留适用的 [来源声明](NOTICE)。柒豆熊、品牌标识和原创美术[仅授权非商业使用](ARTWORK.md)，商用须另获书面许可。[第三方声明](THIRD_PARTY_NOTICES.md)

<details>
<summary>使用、改版和转载时，哪些地方要保留署名？</summary>

| 使用场景 | 怎么做 |
| --- | --- |
| 在自己电脑上改功能、换图标 | 可以保留原画自用。配置、密钥、日记和照片请留在个人机器上。 |
| 免费分享带原画的非商业个人版 | 注明出处、改动和非官方身份，保留 [美术条款](ARTWORK.md) 和代码许可声明。 |
| 将代码用在商业产品里 | 允许。请使用自己的品牌和有权商用的素材。商用柒豆熊形象、Logo 或原创美术须另获书面许可。 |

本项目有权授权的原创程序代码、构建脚本、测试和服务端运行所需的提示词采用 [Apache License 2.0](LICENSE)。个人改动无需公开，协议也不要求将修改合回主线。

角色、品牌标识和原创美术见 [ARTWORK.md](ARTWORK.md)。第三方材料遵循[各自的许可](THIRD_PARTY_NOTICES.md)。设计稿、参考图和内部文档不因代码开源而一并获得 Apache-2.0 授权。

### 什么时候需要说明来源

- **自己使用或修改**。没有向他人分发代码或程序时，代码许可不要求公开署名。仅提供网络服务且未分发软件时同样如此。交付给浏览器的前端代码或可下载的客户端要单独判断。
- **分发源码或安装包**。随附 Apache-2.0 全文，保留适用的版权和来源说明。在改动过的文件中显著标明已修改。分发衍生作品时，请按第 4 条保留 [NOTICE](NOTICE) 中与所用部分相关的署名，可以放在随附的 NOTICE、源码或文档中，也可以放在程序通常展示第三方声明的地方。欢迎在项目介绍里标注「基于手账熊 DouBear · 柒豆熊」，无需在启动画面展示。
- **分享含原画的个人版、截图或演示**。还要遵守[美术条款](ARTWORK.md)，标明美术和角色出处。署名不代表获得美术商用授权。

含原画的非商业个人版可以使用下面的署名，并另列实际改动。

> 基于「手账熊 DouBear · 柒豆熊」开发的非官方个人版。美术与角色来自原项目，仅限非商业使用。

</details>
