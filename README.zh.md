<div align="center">

<img src="docs/design/brand/nema-room-preview.png" width="96" height="96" alt="Nema Room" />

<h1>Nema Room</h1>

<p><strong>让项目保持对齐，从讨论直到交付。</strong></p>

<p>
<a href="https://github.com/Nema-Project/nema-room/releases/latest"><img src="https://img.shields.io/github/v/release/Nema-Project/nema-room?style=flat-square&color=555" alt="Latest release" /></a>
<a href="https://github.com/Nema-Project/nema-room/actions/workflows/ci.yml"><img src="https://github.com/Nema-Project/nema-room/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
<a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-555?style=flat-square" alt="License: MIT" /></a>
</p>

<p>
<a href="https://github.com/Nema-Project/nema-room/releases/latest">下载</a> ·
<a href="#快速开始">快速开始</a> ·
<a href="#从讨论到交付">工作流</a> ·
<a href="#文档与反馈">文档</a> ·
<a href="ROADMAP.md">路线图</a>
</p>

<p><strong>简体中文</strong> · <a href="README.md">English</a> · <a href="README.ja.md">日本語</a></p>

</div>

Nema Room 是在本机运行的项目对齐副驾。需求、约束和取舍很容易散落，同一条需求也可能被读成不同的意思。在这里和 Agent 一起讨论：保留来源和 Git 历史，分清你的原话和 Agent 的推断，冲突在写进计划之前先澄清。批准 spec 和 plan 后交给 **Codex 或 Claude Code**，提交上报再回到讨论里。

<img src="docs/screenshots/room.png" width="1100" alt="账单导出的示例讨论，右侧知识面板显示需求、决策和待确认问题。" />

<p align="center"><sub>一段示例讨论，以及可以检查、修正、追溯的知识条目。</sub></p>

<a id="功能"></a>

## 为什么用 Nema Room

- **按标签导航。** 给知识条目加标签，按单个标签筛选面板，在 `@` 中展开为有效条目的提及，分享页也会显示标签。
- **把理解对齐。** 把散落的记录收成同一份。新的说法和已有决策冲突时，副驾会在话题里提问，并等你来定。
- **保留决策依据。** 需求、决策、取舍和待确认问题都有来源，用户陈述与 Agent 推断明确区分。
- **让知识有版本。** 修改记录在 Git 中；修正或撤回条目时，历史与来源仍然保留。
- **带着代码讨论。** 绑定本机仓库，搜索主分支的已提交快照，生成代码图并提示可能过时的内容。
- **明确交接内容。** 生成开发包、澄清阻塞问题，人工批准 spec 和 plan 后再交给编码 Agent。
- **把证据带回讨论。** 把提交上报关联到需求，在讨论里查看这些 Git 证据。

**为什么叫 Nema？** 这个名字来自日语「根回し」（nemawashi），指在决定之前先把理解和顾虑理清。Nema Room 把这种协调留在明处：不同意见保持可见，决定则带着证据。

<sub>中文、英文、日文界面 · 明暗主题 · 独立讨论话题</sub>

<details>
<summary>展开查看：一条需求的依据</summary>

每条需求都能回到原话，查看记录原因，区分用户陈述与 Agent 推断。

<img src="docs/screenshots/entry.png" width="1100" alt="需求条目展示用户原话、记录原因和依据类型。" />

</details>

## 快速开始

<a id="桌面应用预览"></a>

### 桌面应用

| 平台 | 从[最新发布页](https://github.com/Nema-Project/nema-room/releases/latest)下载 |
| --- | --- |
| Windows x64 | `.exe` 安装包，或 `.zip` 便携应用（解压后运行 `Nema.exe`），二选一 |
| macOS · Apple 芯片 | `.dmg` |
| Linux / Intel Mac | 使用 [Web / Compose](#web--compose) |

1. 安装 [Git 2.31 或更新版本](https://git-scm.com/downloads)，然后安装并打开 Nema Room。窗口会立刻出现，并在本机核心启动期间显示启动画面和当前阶段。下次打开会进入上次的工作区。Node 和数据库已随包提供，无需 Docker。
2. 在**应用设置 → 模型**中连接 ChatGPT 订阅、Claude 订阅、兼容 Responses API 的 API 密钥或 OpenCode（用它自己的 CLI 登录）。同一页底部可以再添加账户，见[多个账户与自动路由](docs/guide.zh.md#accounts)。
3. 创建工作区，开始讨论；需要代码上下文时，再绑定本机仓库。

> **预览版本。** Windows 版本未签名，macOS 使用临时签名且未经公证。请先按发布页的校验和核对下载。若 macOS 拒绝打开，把应用拷进“应用程序”文件夹后运行 `xattr -dr com.apple.quarantine "/Applications/Nema Room.app"` 去掉下载隔离标记，或在“系统设置 → 隐私与安全性”里选“仍要打开”。应用会提示新版本，但不会自动安装。升级前请备份 `~/.nema/desktop`。首次启动、便携 ZIP 与已知限制见[桌面使用指南](docs/guide.zh.md#desktop)。

<a id="首版范围与环境要求"></a>

### Web / Compose

PostgreSQL、hub 和 web 运行在容器里，daemon 运行在本机。需要 **Node.js ≥ 24**、**Git**、**Docker** 和 **Docker Compose v2**，系统可以是 Windows、macOS 或 Linux。

```sh
git clone https://github.com/Nema-Project/nema-room.git
cd nema-room
# 仅 Linux 和 macOS。Windows 上的 Docker Desktop 不需要这一行。
export NEMA_UID="$(id -u)" NEMA_GID="$(id -g)"
node scripts/setup.mjs --lang zh
```

向导检查依赖、从源码构建并启动服务，再引导配置模型；已有 `.env` 会保留。保持本机 daemon 运行，然后打开 [localhost:3000](http://localhost:3000)。只检查环境：`node scripts/setup.mjs --lang zh --check`。

daemon 的 agent 运行时配置好之前，空白首页会显示一份清单，工作区里会显示可关闭的横幅，消息将使用尚未配置的默认账户时输入框会就地提示；检查结果为「已配置」后它们不再给出建议。「已配置」只表示运行 daemon 的机器上命令与本机凭据文件存在且格式可用，不表示令牌有效或任务会成功。远程 hub 下，请在运行 daemon 的机器上操作，而不是在浏览器里；在那台机器上用 `npx @nema-project/nema@<hub 版本> daemon --hub <hub 地址>` 启动它。

如果机器只能经代理出网，`nema config set proxyEnv forward` 可让 Claude Code 与 OpenCode 任务使用 daemon 环境中的代理连接 API。默认不转发，详见[代理配置与降级](docs/guide.zh.md#models)。

**不克隆安装。** 从 `v0.1.6` 起，每个 Release 都附带一份 `docker-compose.yml`，hub 与 web 镜像钉在该版本上。多架构工作流发布的版本支持 `linux/amd64` 和 `linux/arm64`，Docker 会自动选择宿主机架构。旧版本 tag 不变，可能不含 arm64。宿主机 daemon 用 `npm i -g @nema-project/nema@<版本>` 安装同一版本：hub、web 和 daemon 必须一致，且不会自动升级。分步脚本、升级方法和端口说明见[安装指南](docs/guide.zh.md#source-installation)与 [Web / Compose 环境要求](docs/guide.zh.md#requirements)。

### 远程 hub（多人）

远程 hub 是面向受信网络中小团队的可选形态。一个独立 hub 服务整个团队，后端为 PostgreSQL 与 web 界面；每个人在自己的机器上运行自己的 daemon，模型凭证与仓库检出保留在各人本机上。单用户安装不受影响：不设 `NEMA_HUB_REMOTE=1` 时 hub 行为与以前完全一致，桌面版永远不开启此形态。

> **仅限受信网络。** 远程形态只支持局域网或自备 VPN 组网。hub 自身不做 TLS 终止，也不管理证书。永远不要把 hub 直接暴露到公网。

| 变量 | 含义 |
| --- | --- |
| `NEMA_HUB_REMOTE=1` | 开启远程形态。仅独立 hub 可用。 |
| `NEMA_HUB_ALLOWED_HOSTS` | hub 接受的 Host，逗号分隔的主机名或 `host:port`，例如 `hub.example.lan`。回环（`127.0.0.1` / `localhost`）恒允许，其余一律 403。仅远程开启时生效。 |
| `NEMA_HUB_HOST` | hub 绑定地址，例如容器内的 `0.0.0.0`。Compose 文件已绑定 `0.0.0.0`；独立 hub 的默认值仍为 `127.0.0.1`。 |
| `NEMA_WEB_ORIGIN` | 允许携带凭据调用 hub 的 web 来源，逗号分隔。必须包含浏览器实际使用的 Web 页面来源，例如与 hub 共用同一 TLS 终止反代提供时的 Web 页面来源 `https://nema.example.lan`。 |
| `NEMA_HUB_PUBLIC_URL` | 远程 daemon 必须能访问到的 hub 公网来源，例如 `https://hub.example.lan`。hub 前有 TLS 终止反代时设置它；不设时 daemon 使用自己连接时的地址，反代后会是 `http://`。 |
| `NEMA_HUB_URL` | （web 容器）浏览器访问 hub 的地址。远程形态下设为 hub 的局域网地址。 |

Compose 默认只把 hub 与 web 端口都发布在 `127.0.0.1` 上。要服务局域网，需把端口发布到局域网接口：改 hub 的 `ports:` 项；web 则把 `NEMA_WEB_BIND` 设为局域网地址，或经反向代理提供。在 `.env` 中把 `NEMA_WEB_ORIGIN` 设为 Web 页面的来源，并把 `NEMA_HUB_URL` 设为浏览器访问 hub 的地址。只发布 hub 端口时，别的机器仍打不开登录页。

搭建顺序：设好远程变量后启动 hub；用 hub 写入 `<dataDir>/bootstrap-token` 的一次性引导令牌（权限 `0600`，路径见 hub 日志；Compose 下用 `docker compose logs hub` 查看，或读 `${NEMA_DATA_HOST_DIR:-~/.nema/data}/bootstrap-token`）经 `POST /api/auth/bootstrap` 创建第一个账户；在 web 登录页登录，账户填该响应里的 `userId`（`usr_…`）；邀请下一个人（`POST /api/auth/invites`，对方用 `POST /api/auth/invites/accept` 接受，响应里带对方的 `userId`；目前只能经 API 接受，web 没有对应页面）；把对方加入工作区（`POST /api/workspaces/:id/members`）；每个人在**应用设置 → daemon 管理**中生成注册码并注册自己的 daemon（`nema daemon register --hub <hub 地址>`，再 `nema daemon --hub <hub 地址>`）。只有工作区成员能读工作区；主机级路由仅限 hub 管理员，其他已登录账户访问得 403。

远程形态下会话 cookie 恒带 `Secure`，因此浏览器必须通过 `https` 访问 hub——部署者自备反代。Web 登录页在远程形态下也必须经 HTTPS 提供——可由同一反代提供——因为经局域网明文 HTTP 下发的登录页可能被篡改以窃取密码，hub 的 HTTPS 保护不了该页面。受信 VPN 只保护网络连接，不能替代 HTTPS：经 VPN 用明文 `http://` 访问局域网地址时，浏览器看到的仍是 HTTP，不会把 cookie 发回，登录无法保持。`http://localhost` 仍可用于回环开发，因为浏览器把 localhost 视为安全上下文。会话 cookie 为 `SameSite=Lax`，因此 web 与 hub 必须同站，不支持跨站部署。hub 在 `127.0.0.1:4400` 时，web 须在 `127.0.0.1:3000` 打开：`localhost:3000` 不能登录该 hub，因为 `localhost` 与 `127.0.0.1` 是不同站点。完整说明见[远程 hub](docs/guide.zh.md#remote-hub-multi-user)。

## 从讨论到交付

交付是一条回路：提交上报会回到讨论里。

1. **讨论** — 发送想法和取舍，检查 Agent 的理解；用 `/thread` 开启独立讨论。
2. **连接** — 在**工作区设置 → 仓库**中绑定本机仓库，把已提交的代码带入讨论。
3. **整理** — 开启 `superpowers`，选择 active 需求，生成包含 spec 和 plan 的开发包，回答阻塞问题。
4. **批准** — 人工审阅后交给编码 Agent 获取；编辑或重新生成会撤销批准。
5. **跟踪** — 把提交上报和对应的 Git 证据带回讨论。

输入 `@` 可在整个工作区搜索知识条目、已发送的文件和话题。不输入关键词时，使用 **下一页提及候选** 或 **Page Down** 浏览更早的目标，每页每组最多八条，也能找到前 500 条之外的目标。提及只是上下文指针，不会改变决策。

```text
讨论 → 需求与决策 → 已批准的 spec + plan → 编码 Agent
          ↑                                  │
          └────────── 提交上报 ──────────────┘
```

在已绑定的代码仓库里，编码 Agent 用 `nema wp list` 和 `nema wp get W-1` 获取开发包。详见 [CLI 上报与 hooks](docs/guide.zh.md#workflow)；桌面安装使用[随包的 CLI 启动器](docs/guide.zh.md#desktop)。

> **`verified` 分两种。** *提交已核对*：所引提交存在、已在主分支上、改过声称的文件，不代表测试通过。*验收已确认*：你自己确认了这条需求。

<a id="数据隐私与已知限制"></a>

## 数据与边界

- **本机存储。** 桌面数据位于 `~/.nema/desktop`；Web / Compose 使用 PostgreSQL 和本机知识 Git 仓库。
- **模型会收到上下文。** 聊天、知识、附件和工具读取的代码会发送给所选模型服务商。本机存储不等于离线推理。
- **扩展由你开关。** 在插件页启用、停用、安装或移除扩展、Skill 和 MCP 服务器。已安装区会标出不可用的数量。Skill 会标明某个运行时缺少的能力，以及名称与目录不一致。本版本不会把 MCP 工具交给 Agent。
- **按需连接 GitHub。** 插件使用本机已登录的 `gh`，仅访问绑定仓库；写入需在工作区单独开启。
- **代码图谱按需下载。** 为代码搜索建仓库索引的 Graphify 不随包附带。第一次用到图谱时（例如绑定仓库）会先显示大小并征得同意，再从上游来源下载到 `~/.nema/runtime/graphify/`；每个文件都按 Nema 随附的锁校验（升级以及已升级副本的修复，按解析这次升级时记录的候选锁校验），启动时不下载任何东西。拒绝或下载失败只会停用图谱功能。已安装的副本如果停跑，可以在**工作区设置 → 代码与插件**中重装修复（或用 `nema components install graphify --force`）。升级 Nema Room 后，之前安装的副本若与随附的锁不匹配会被停用，在该页面重装一次即可恢复图谱功能；工作区里已生成的图谱文件不受影响。**应用设置 → 组件**里有下载镜像、离线开关；Graphify 已安装时还会检查更新，默认从 `pypi.org` 读取版本元数据，而随包的 wheel 来自 `files.pythonhosted.org`（自动检查每天最多一次；手动「检查更新」不受此限），并可以显式升级或回退到随包版本。断网的机器可以用 `nema components pack` 在别处制包，再用 `nema components import` 导入。npm 和 Compose 的宿主机 daemon 走同一流程。见[代码图谱组件](docs/guide.zh.md#components)。
- **面向本机使用。** 你可以为一个工作区的知识库创建和吊销只读分享链接；链接令牌只存哈希，不存明文。仍然没有公开的多用户认证；可选的远程 hub 只为受信网络增加账户，见上文。多设备同步、托管备份和托管团队账户还没有。
- **消息记录作者。** 单用户看不到变化，旧消息不补填作者。在「应用设置 → 通用」里设置的显示名，只有工作区有两个及以上成员时才会发给模型；分享页永远不显示人。

更多：[存储、备份与已知限制](docs/guide.zh.md#data) · [插件、Skill 与 MCP](docs/guide.zh.md#models) · [附件](docs/guide.zh.md#attachments)。源码仓库的副本不是应用数据备份。

<a id="模型运行方式"></a>
<a id="开发与升级"></a>

源码开发：`npm run dev -w apps/web` 显式启用 `NEMA_SHARE_SOURCE_DEV=1`，web 绑定 `127.0.0.1`。仅开发模式下，缺少包装层 peer header 时改查实际 TCP 对端是否为私网地址。生产仍必须有包装层 header；此选项不启用公网分享。

## 文档与反馈

| 文档 | 内容 |
| --- | --- |
| [使用指南](docs/guide.zh.md) | 安装、模型配置、桌面操作、CLI、备份与升级 |
| [技术参考](docs/reference.zh-CN.md) | 命令、开发包格式、插件与实现细节 |
| [参与贡献](CONTRIBUTING.md) | 开发环境、目录结构与检查命令 |
| [Agent 开发规范](AGENTS.md) | 本地与远程编码 Agent 共用的约定 |
| [桌面构建指南](scripts/desktop/README.md) | 本机构建、随包工具与打包 |
| [路线图](ROADMAP.md) | 稳定化优先级与验收证据 |
| [变更记录](CHANGELOG.md) | 各版本的改动 |

发现问题或有新想法？[提交 issue](https://github.com/Nema-Project/nema-room/issues/new/choose)，附上操作系统、安装方式和脱敏后的错误信息。欢迎使用中文、英文或日文参与贡献。

安全问题请通过 [GitHub 私密漏洞报告](https://github.com/Nema-Project/nema-room/security/advisories/new) 提交，并先读[安全策略](SECURITY.md)。不要在公开 issue 或 PR 提交敏感详情。

---

[MIT](LICENSE) © Nema-Project contributors。第三方许可与来源：[archify](vendor/archify/VENDORED.md) · [superpowers rules](vendor/superpowers-rules/VENDORED.md)。
