# DouBear（豆豆小镇）开门插件

**只负责开门。**

- 在思源顶栏放一个按钮，点它打开 `http://127.0.0.1:6820/`（豆豆小镇小镇页面）。
- 不在这里做纸页、不做编辑、不做登录、不做管理台。
- 页面本身是独立的：先跑 `node services/doubear/src/server.ts`，插件才有东西可开。

## 安装

把 `plugins/doubear` 整个目录复制到工作空间的 `data/plugins/` 下：

```
<工作空间>/data/plugins/doubear/
├── plugin.json
├── index.js
├── README.md
└── README_zh_CN.md
```

然后在 思源 → 设置 → 集市 → 已下载 里启用「豆豆小镇」，刷新界面。

## 说明

- 页面地址写死在 `index.js` 顶部的 `URL`，换端口就改这一行。
- 按钮挂在顶栏 `#barWorkspace` 之后；顶栏没就绪时会重试最多 30 秒。
- 这是首版的临时插件形态（普通脚本注入），后面如果要做正式插件再按官方模板打包。
