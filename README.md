# boss-helper-plus · 直聘 AI 求职助手

[![GitHub Release](https://img.shields.io/github/v/release/bylxgodking/boss-helper-plus?label=GitHub%20Release)](https://github.com/bylxgodking/boss-helper-plus/releases/latest/)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

> [!CAUTION]
> **非商用声明**：本项目为学习交流性质的开源项目，**禁止用于商业用途**（沿用上游作者声明）。
>
> **风险提示**：使用本扩展可能触发招聘平台风控（如黑号、封号、权重降低等），请自行评估并承担相应风险，本项目不承担任何责任。
>
> **衍生说明**：本项目 fork 自 [Ocyss/boss-helper](https://github.com/Ocyss/boss-helper)，在原项目基础上进行二次开发与功能增强，原作者为 [Ocyss_04](https://github.com/Ocyss)，在此致谢并保留其 MIT 版权声明。

## 项目介绍

Boss 直聘助手，旨在减少投递简历的麻烦、提高求职效率。支持丰富的筛选规则与 AI 集成：不但能筛选岗位，还能自动打招呼、基于完整对话进行 AI 自动回复，并提供实时任务看板与日志。

技术栈：WXT + Vue 3 + NuxtUI@4 + TailwindCSS@4，浏览器扩展形式，仅在 `zhipin.com` 域名下注入脚本。

### 与上游项目的关系

| 项目 | 地址 | 说明 |
| --- | --- | --- |
| 上游原版 | <https://github.com/Ocyss/boss-helper> | 原作者 Ocyss_04，MIT 许可 |
| 本仓库（衍生版） | <https://github.com/bylxgodking/boss-helper-plus> | 基于上游二次开发，独立维护，同样遵循 MIT 许可 |

本项目尊重并保留上游作者的版权与许可声明，详见 [许可与合规声明](#许可与合规声明)。上游原版在 Chrome / Edge / Firefox 插件商店的条目属于 Ocyss/boss-helper，与本衍生版并非同一发布渠道。

## 主要功能

- **岗位筛选**：公司名、岗位名、工作内容、HR 职位、工作地址、薪资范围等规则，支持包含/排除与关键词语义识别。
- **AI 筛选**：接入自定义大模型，结合岗位与简历内容进行匹配筛选；支持上传 PDF 简历参与匹配。
- **自动打招呼**：模板语言（支持个人事实/底线配置）、多模型管理、按真实抓包对齐的发简历流程。
- **AI 自动回复**：基于完整对话做意图识别，自动同意交换联系方式/交换微信等 BOSS 系统卡片并补扫历史；拿不定主意时提醒用户介入，支持调试模式与多 Agent 实时看板。
- **可视化看板**：打招呼与自动回复两条 Agent 流水线独立展示，像素办公室（2D / 3D 实景）实时呈现运行状态。
- **配置与数据**：配置导出/导入自动携带简历数据，支持缓存配置与清理；统计、日志面板与已发简历企业汇总。

> 详细模板变量见 [TEMPLATE_VARIABLES.md](./TEMPLATE_VARIABLES.md)，贡献规范见 [CONTRIBUTING.md](./CONTRIBUTING.md)。

## 安装

本项目通过 GitHub Release 发布，请前往 [Releases](https://github.com/bylxgodking/boss-helper-plus/releases/latest/) 下载对应浏览器的构建包：

- **Chrome / Edge**：下载 `chrome-mv3.zip` / `edge-mv3.zip`，解压后到 `chrome://extensions`（或 `edge://extensions`）开启「开发者模式」→「加载已解压的扩展程序」。
- **Firefox**：下载 `firefox-mv3.zip`，通过 `about:debugging#/runtime/this-firefox`→「临时载入附加组件」加载。

如需从源码构建，参考 [发布版本](docs/releasing.md)。

> 以上为本地加载方式。上游原版在 Chrome / Edge / Firefox 商店的条目属于 Ocyss/boss-helper，请留意区分。

## 项目预览

[![卡片状态](docs/img/shot_2024-04-14_23-08-03.png)](docs/img/shot_2024-04-14_23-08-03.png)
[![账户配置](docs/img/shot_2024-04-14_23-09-05.png)](docs/img/shot_2024-04-14_23-09-05.png)
[![统计界面](docs/img/shot_2024-04-02_22-25-25.png)](docs/img/shot_2024-04-02_22-25-25.png)
[![配置界面](docs/img/shot_2024-04-02_22-26-54.png)](docs/img/shot_2024-04-02_22-26-54.png)
[![日志界面](docs/img/shot_2024-04-02_22-32-25.png)](docs/img/shot_2024-04-02_22-32-25.png)

## 隐私与安全

扩展不自动收集个人信息。用户自愿填写的 API Key、API Base URL、平台 Cookie 等仅保存在本地浏览器存储，不上传至本项目服务器；AI 调用由用户自行配置并直连所选服务。详见 [隐私政策](./PRIVACY.md)。

## 许可与合规声明

### 1. 开源许可

本项目及所基于的上游代码均采用 **MIT License**，许可全文见 [LICENSE](./LICENSE)。

- 上游版权声明：`Copyright (c) 2024 Ocyss(git@ocyss.icu)`，依 MIT 许可要求在本项目所有副本及实质部分中完整保留。
- 依据 MIT 许可，允许使用、复制、修改、合并、发布、分发、再许可及销售本软件副本，前提是保留上述版权声明与许可声明。
- 本项目为上游的衍生作品，二次开发部分的改动以本仓库提交记录为准，同样遵循 MIT 许可发布。

### 2. 使用限制

沿用上游作者的声明：本项目**仅供学习交流，禁止用于商业用途**。任何商业化的分发、售卖或增值服务均不在授权范围内，请尊重原作者与贡献者的意愿。

### 3. 第三方声明与商标

「Boss 直聘」及相关名称、标识、商标归其权利人（北京华品博睿网络技术有限公司）所有。本项目为独立的第三方浏览器扩展，**与 BOSS 直聘官方无任何隶属、合作、授权或背书关系**。项目中提及的第三方服务（如 AI 模型服务、高德地图 API 等）由用户自行开通并遵循其各自服务条款。

### 4. 免责声明

本软件按「现状」提供，不附带任何明示或默示担保（包括但不限于适销性、特定用途适用性与不侵权保证）。使用本扩展所产生的任何后果，包括但不限于账号受限、封禁、权重降低、数据丢失或因调用第三方 AI 服务产生的费用与合规问题，均由使用者自行承担；作者与贡献者不承担任何责任。

### 5. 反馈与问题

如发现合规或版权方面的问题，请通过 [Issues](https://github.com/bylxgodking/boss-helper-plus/issues) 联系，我们会及时处理。

## 参与贡献

欢迎 Fork 并提交 Pull Request：

1. Fork 本仓库并克隆到本地。
2. 在新分支上进行更改：`git checkout -b 您的分支名称`
3. 提交更改：`git commit -am '描述您的更改'`
4. 推送到您的 Fork：`git push origin 您的分支名称`
5. 提交 Pull Request，并遵循 [CONTRIBUTING.md](./CONTRIBUTING.md) 的规范。

## 鸣谢

- 上游原版及作者 [Ocyss_04](https://github.com/Ocyss) — <https://github.com/Ocyss/boss-helper>
- <https://github.com/yangfeng20/boss_batch_push>
- <https://github.com/lisonge/vite-plugin-monkey>
- <https://github.com/chatanywhere/GPT_API_free>
- <https://uiverse.io/>
- <https://www.runoob.com/manual/mqtt/protocol/MQTT-3.1.1-CN.pdf>

## 类似项目

- <https://github.com/Frrrrrrrrank/auto_job__find__chatgpt__rpa>
- <https://github.com/noBaldAaa/find-job>

## Star 趋势

<a href="https://star-history.dera.page/#bylxgodking/boss-helper-plus&Date">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://star-history.dera.page/svg?repos=bylxgodking/boss-helper-plus&type=Date&theme=dark" />
   <source media="(prefers-color-scheme: light)" srcset="https://star-history.dera.page/svg?repos=bylxgodking/boss-helper-plus&type=Date" />
   <img alt="Star History Chart" src="https://star-history.dera.page/svg?repos=bylxgodking/boss-helper-plus&type=Date" />
 </picture>
</a>
