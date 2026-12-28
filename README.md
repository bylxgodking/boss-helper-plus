# boss-helper-plus · 直聘 AI 求职助手

[![GitHub Release](https://img.shields.io/github/v/release/bylxgodking/boss-helper-plus?label=GitHub%20Release)](https://github.com/bylxgodking/boss-helper-plus/releases/latest/)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

> [!CAUTION]
> 仅供学习交流，禁止用于商业用途（沿用上游声明）；使用本扩展可能触发平台风控（封号、降权等），风险自担。
>
> 本项目 fork 自 [Ocyss/boss-helper](https://github.com/Ocyss/boss-helper)（原作者 [Ocyss_04](https://github.com/Ocyss)，MIT 许可），在原版基础上做了大量二次开发与功能增强。

## 项目介绍

Boss 直聘 AI 求职助手：自动筛选岗位、自动打招呼，并通过 AI 自动回复 HR——支持意图识别、自动投递简历、自动接受工作地点与交换微信，多 Agent 并行回复不同 HR，配合实时 Agent 看板查看运行状态。

技术栈：WXT + Vue 3 + NuxtUI@4 + TailwindCSS@4，仅在 `zhipin.com` 域名下注入脚本。

## Plus 新增功能

### AI 自动回复 HR

接入自定义大模型，基于完整对话上下文理解 HR 消息并自动生成回复；拿不准主意时标记待人工介入，不阻塞其他会话。

![自动回复 HR 配置与意图识别](docs/img/bc6604553a6049eb7a257c7146ac0b95.png)

![聊天界面与自动回复日志](docs/img/1aca1f981df96901d2226fa9f882ebf8.jpg)

### 意图识别 + 自动投递简历

AI 对 HR 意图进行分类（`reply` / `send_resume` / `skip` / `need_human`）：HR 索要简历时自动发送所选附件简历，识别到无需处理时自动跳过，需要人工判断时提醒用户介入。

### 自动接受工作地点 / 交换微信

自动同意 HR 发来的 BOSS 系统卡片，包括**接受工作地点**、**交换联系方式**、**交换微信**、请求简历等，并支持补扫历史卡片。

![简历投递与自动同意系统卡片配置](docs/img/01c69e43f711bfd105befa90def4ea4a.png)

### 多 Agent 同时回复 HR

回复侧 Agent 池支持 1-8 个并行 worker，同时处理不同 HR 的会话；右下角实时状态栏展示当前正在回复的 HR 与进度。

![BOSS 页面与自动回复状态栏](docs/img/bffa6b7d63ccc74db4e67303c869b3a1.png)

### Agent 实时看板

像素办公室看板同时展示打招呼 Agent 与自动回复 Agent，支持 2D 俯视 / ISO 等距 / 3D 实景视图，实时呈现队列、积压、今日已回、待人工与事件流。

![Agent 实时看板](docs/img/e384d9062b278334691786c516bbc19c.png)

## 基础功能

- **岗位筛选**：公司名、岗位名、工作内容、HR 职位、工作地址、薪资范围等规则，支持包含/排除与关键词识别。
- **AI 筛选**：接入自定义大模型匹配岗位与简历（支持上传 PDF 简历）。
- **自动打招呼**：模板语言、个人信息与底线配置、多模型管理。
- **配置与统计**：配置导出/导入自动携带简历数据，缓存配置与清理，统计、日志面板与已发简历企业汇总。

> 模板变量见 [TEMPLATE_VARIABLES.md](./TEMPLATE_VARIABLES.md)，贡献规范见 [CONTRIBUTING.md](./CONTRIBUTING.md)。

## 安装

前往 [Releases](https://github.com/bylxgodking/boss-helper-plus/releases/latest/) 下载对应浏览器的构建包：

- **Chrome / Edge**：下载 `chrome-mv3.zip` / `edge-mv3.zip`，解压后在扩展管理页开启「开发者模式」→「加载已解压的扩展程序」。
- **Firefox**：下载 `firefox-mv3.zip`，通过 `about:debugging#/runtime/this-firefox`→「临时载入附加组件」加载。

源码构建见 [发布版本](docs/releasing.md)。上游原版在 Chrome / Edge / Firefox 商店的条目属于 Ocyss/boss-helper，请留意区分。

## 隐私与安全

扩展不自动收集个人信息。API Key、API Base URL、平台 Cookie 等仅保存在本地浏览器存储，不上传服务器；AI 调用由用户自行配置并直连所选服务。详见 [隐私政策](./PRIVACY.md)。

## 合规声明

- **开源许可**：本项目采用 [MIT License](./LICENSE)，保留上游版权声明 `Copyright (c) 2024 Ocyss(git@ocyss.icu)`，衍生部分同样遵循 MIT 发布。
- **使用限制**：沿用上游声明，仅供学习交流，禁止用于商业用途。
- **第三方声明**：「Boss 直聘」等商标归其权利人所有，本项目为独立第三方工具，与 BOSS 直聘官方无任何隶属、合作或背书关系；AI 模型、高德地图等第三方服务由用户自行开通并遵循其条款。
- **免责声明**：本软件按「现状」提供，不附带任何担保；因使用产生的账号受限、封禁、降权、费用等后果由使用者自行承担，作者与贡献者不承担责任。
- 发现合规或版权问题请通过 [Issues](https://github.com/bylxgodking/boss-helper-plus/issues) 联系处理。

## 参与贡献

1. Fork 本仓库并克隆到本地。
2. 在新分支上进行更改：`git checkout -b 您的分支名称`
3. 提交更改：`git commit -am '描述您的更改'`
4. 推送到您的 Fork：`git push origin 您的分支名称`
5. 提交 Pull Request，并遵循 [CONTRIBUTING.md](./CONTRIBUTING.md)。

## 鸣谢

- 上游原版及作者 [Ocyss_04](https://github.com/Ocyss) — <https://github.com/Ocyss/boss-helper>
- <https://github.com/yangfeng20/boss_batch_push>
- <https://github.com/lisonge/vite-plugin-monkey>
- <https://github.com/chatanywhere/GPT_API_free>
- <https://uiverse.io/>
- <https://www.runoob.com/manual/mqtt/protocol/MQTT-3.1.1-CN.pdf>

## Star 趋势

<a href="https://star-history.dera.page/#bylxgodking/boss-helper-plus&Date">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://star-history.dera.page/svg?repos=bylxgodking/boss-helper-plus&type=Date&theme=dark" />
   <source media="(prefers-color-scheme: light)" srcset="https://star-history.dera.page/svg?repos=bylxgodking/boss-helper-plus&type=Date" />
   <img alt="Star History Chart" src="https://star-history.dera.page/svg?repos=bylxgodking/boss-helper-plus&type=Date" />
 </picture>
</a>
