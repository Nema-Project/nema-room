# 参与贡献

English and Japanese readers: the commands below match the READMEs. Issues and pull requests may be written in Chinese, English, or Japanese. This guide is in Chinese.

Nema Room 是在本机运行的需求讨论室，采用 [MIT License](LICENSE)。贡献前请先读 [README](README.zh.md) 和[使用指南](docs/guide.zh.md)。本地与远程编码 Agent 共用根目录的 [AGENTS.md](AGENTS.md)；Claude Code 通过 [CLAUDE.md](CLAUDE.md) 引用同一份规范。当前优先级与验收标准见 [ROADMAP.md](ROADMAP.md)。

## 开发环境

需要 Node.js 24 或更高、npm 和 Git。开发模式只用 Docker 跑 PostgreSQL。

```bash
npm ci
cp .env.example .env
npm run build -w apps/hub
npm run build -w apps/cli
npm run db:up
npm run dev
```

另开一个终端：

```bash
node apps/cli/dist/index.js daemon
```

已有 `.env` 时不要覆盖。开发模式不要同时启动 Compose 里的 hub 和 web，端口会冲突。CLI 不会自动读取根目录 `.env`。

`tsc` 是 TypeScript 7 原生编译器；`typescript` 包名指向的 6.0 兼容包没有 `tsserver.js`，VS Code 会退回自带版本。要在 VS Code 里用 6.0 语言服务，在自己的工作区设置里写 `"js/ts.tsdk.path": "node_modules/@typescript/old/lib"`（旧版 VS Code 用 `typescript.tsdk`），再从命令面板运行 `TypeScript: Select TypeScript version`，选工作区版本；不要提交 `.vscode/` 目录。要 7.x 的编辑体验，装 TypeScript 原生预览扩展（`TypeScriptTeam.native-preview`），装好后自动成为默认。这套安排是临时的，typescript-eslint 支持 TypeScript 7 后撤掉。

`npm run up` 用当前检出构建 hub 和 web。Linux 和 macOS 上先执行 `export NEMA_UID="$(id -u)" NEMA_GID="$(id -g)"`，再执行 `npm run up`。Windows 上的 Docker Desktop 不需要这条 export。单独执行 `docker compose up` 会从 GHCR 拉取镜像；仓库树里的 `docker-compose.yml` 是模板，镜像用的是 `${NEMA_IMAGE_TAG:-latest}` 插值，不是安装入口。开发 main 请用 `npm run up` 从源码构建；公开安装请取 Release 上的 `docker-compose.yml` 资产，它由模板按该 Release 的版本渲染、双镜像都钉在那个版本上。这些镜像从 tag `v0.1.4` 起发布；多架构工作流产出的版本（v0.3.0 起）同时支持 `linux/amd64` 与 `linux/arm64`。hub 的宿主机端口和容器端口都是 `NEMA_HUB_PORT`（默认 4400）。web 的宿主机端口是 `NEMA_WEB_PORT`（默认 3000），容器内仍是 3000。web 启动时读取 `NEMA_HUB_URL`，compose 默认把它设成 `http://127.0.0.1:$NEMA_HUB_PORT`。

从本仓库跑 Web / Compose 仍走 `node scripts/setup.mjs`。宿主机 daemon 是 npm 包 `@nema-project/nema`，命令名是 `nema`。`@nema-project/nema@0.1.3` 已在 2026-10-27 由维护者账号发布到 npm，这是第一次发布。`v0.1.4` 是受信发布者的第一次发布。开发本仓库时 daemon 仍从当前检出安装。已发布的 hub 按版本安装：`npx @nema-project/nema@<hub 版本>` 或 `npm i -g @nema-project/nema@<hub 版本>`，这个版本号就是所取 `docker-compose.yml` 里两个 `image:` 钉的那个版本：`grep -o 'nema-room-hub:[0-9.]*' docker-compose.yml | head -1 | cut -d: -f2` 打印它，`nema-room-web:` 那条必须打印同一个值。从 `v0.1.6` 起，Release 带固定名 `docker-compose.yml` 资产，最新版本在 `https://github.com/Nema-Project/nema-room/releases/latest/download/docker-compose.yml`（`curl` 要带 `-L`）。不克隆时按[使用指南](docs/guide.zh.md#source-installation)的六步从该文件读出版本、写进 `.env` 的 `NEMA_IMAGE_TAG`；源码检出里的 `scripts/install/public.mjs` 会解析版本、校验 Compose 资产、两个镜像和 npm 包后，把 `NEMA_IMAGE_TAG` 和配套的 `docker-compose.yml` 一起写入。不要把不带版本的 `npx @nema-project/nema` 写成与任意 hub 都匹配的安装方式。

## 目录

| 路径 | 内容 |
| --- | --- |
| `apps/web` | Next.js 界面。用户可见文案在 `apps/web/messages/zh.json`、`en.json`、`ja.json` |
| `apps/hub` | HTTP API、任务与知识 |
| `apps/cli` | `nema` 命令、daemon、模型适配器 |
| `apps/desktop` | Electron 窗口 |
| `apps/local` | 本机运行时、网关和会话 |
| `packages/shared` | 共享类型 |
| `packages/knowledge` | 知识 Git 仓库 |
| `scripts/setup.mjs` | 安装向导 |
| `scripts/desktop/` | 桌面打包 |
| `vendor/` | 第三方快照 |

桌面安装包已发布，支持 Windows x64 与 Apple 芯片；也可从源码构建。当前下载入口与 Web / Compose 安装方式见 README。

## 提交前

按改动范围运行对应检查。所有 pull request 都运行分类、文档检查并输出固定的 `CI gate`。仅明确允许的文档与站点资源、Pages 工作流可跳过重型检查；Agent 指令、可执行文件和混合改动跑完整套件。手动 CI 总是跑完整套件：Windows 平台检查，Ubuntu 完整测试、web 构建和 Compose。macOS 检查不在 CI 里，[合并后才运行](#pull-request)。见 [.github/workflows/ci.yml](.github/workflows/ci.yml) 与 [复用套件](.github/workflows/verify.yml)。仓库 required check 需另行启用，未运行不等于通过。

```bash
npm test
npm run typecheck
npm run typecheck -w apps/cli
npm run lint -w apps/web
npm run build -w apps/web
```

根目录 `typecheck` 不包含 web，web 需要单独构建。

## 约定

- 代码、注释和提交说明使用英文。
- 用户能感知的行为写成 `changelog.d/<slug>.<category>.md` 片段，不要直接改 [CHANGELOG.md](CHANGELOG.md) 的 `## [Unreleased]`。`category` 是 `added`、`changed`、`fixed`、`removed` 或 `security` 之一，对应标题 Added、Changed、Fixed、Removed、Security。
- 安装、配置或使用方式有变时，同时更新 `README.md`、`README.en.md`、`README.zh.md`、`README.ja.md` 以及对应的 `docs/guide.{en,zh,ja}.md` 章节；两份英文 README 保持一致。
- 界面文案同时改三份 `apps/web/messages/*.json`。
- 开发包的中文格式标记必须保留，例如 `## 已定的做法`、`### 任务 1：`、`- 修改：`、`- 满足：`。知识语言为英文或日文时也一样。
- 不要提交 `.env`、令牌、`auth.json` 或 `~/.nema` 里的内容。示例只用 `example.com`、`YOUR_API_KEY_HERE` 这类占位符。
- `vendor/` 只在升级第三方快照时修改。archify 的替换步骤见 [技术参考](docs/reference.zh-CN.md)。保留上游许可证和 `VENDORED.md`。

## 发布准备

功能 PR 把用户可见变更写成 `changelog.d/<slug>.<category>.md` 片段。两次发布之间以这些片段为准，不要直接改 `## [Unreleased]`。准备发布 PR 时，确认这些片段已经齐，然后在仓库根目录执行：

```bash
npm run release:stamp -- <x.y.z>
npm run release:cut -- <x.y.z>
```

`<x.y.z>` 是严格 SemVer，不带 `v`。`release:stamp` 只改 `apps/cli`、`apps/desktop`、`apps/local` 三个 `package.json` 的 `version`，`package-lock.json` 里对应的三条记录，以及 `apps/hub/src/hubVersion.ts` 的 `MIN_DAEMON_VERSION`（hub 的 daemon 下限跟随发布版本），然后运行自检：`check-tag`、compose 模板的形态断言、以及把该模板按新版本渲染后的版本断言。三条 `package.json` 版本事先不一致，或 `package-lock.json` 里对应记录缺失、不是字符串、或与包版本不同，命令在写入前拒绝。自检在写入后失败时，这五个文件会恢复成执行前的内容。它不改也不生成任何 compose 文件，不 commit、不打 tag、不 publish。

仓库树的 `docker-compose.yml` 是模板，双镜像 `image:` 是 `${NEMA_IMAGE_TAG:-latest}`，发布提交里不再改该文件里的镜像 tag。Release 资产由 `node scripts/images/stamp-compose.mjs <x.y.z>` 从模板渲染；`check-images` 对模板跑形态断言、对资产跑版本断言。细节见 [scripts/npm/RELEASE.md](scripts/npm/RELEASE.md)。

`release:cut` 先把 `changelog.d` 里的片段按 Added、Changed、Fixed、Removed、Security 合并进 `[Unreleased]`（同一分类里原有条目在前，片段按文件名升序接在后面），再把合并后的条目移到 `## [<x.y.z>] - <当天日期>`，紧跟在空的 `[Unreleased]` 标题之后。日期是执行命令时的本地日历日，是截稿日，不是打 tag 的日期。之后不要因为实际发布日不同再改这个日期。合并之后 `[Unreleased]` 仍没有条目时命令拒绝，`CHANGELOG.md` 不变，片段也不删除。只有写入成功之后才删除这次合并掉的片段。

`release:cut` 与 `release:stamp` 共用仓库根目录的排他锁 `.nema-release.lock`，两个命令同时跑时后到的一方最多等五秒，然后非零退出并点名持锁进程的 pid 与开始时间；同一版本不会写出第二份小节，片段也不会被两个进程各删一次。锁不会被自动接管（看起来已退出的 pid 可能只是还没被回收的子进程）；错误里点名的进程确实不在了，就删掉 `.nema-release.lock` 重跑。写 `CHANGELOG.md` 之前，`release:cut` 把本次版本、将要写出的 changelog 的 sha256、以及每个要删片段的文件名与 sha256 记进 `.nema-release-cut.json`，所以「changelog 已写、片段没删完」中断后重跑只补齐删除并清掉该文件，不报「小节已存在」，也不重写内容；中断之后被改过的片段会留着给下一次发布。journal 属于另一个版本时命令拒绝并点名应先跑的命令。这两个文件都在 `.gitignore` 里。

然后写 ROADMAP 记录。tag 仍由维护者单独创建，不从 CI 创建。要打 tag 的那个 SHA 必须同时有两次整体成功的运行，缺失、进行中、被取消或失败都不行：

- 该 SHA 在 `main` 上的 `CI` 运行：`gh run list --workflow ci.yml --branch main --commit <sha>`。
- 该 SHA 的 `macOS checks` 运行：`gh run list --workflow macos.yml --branch main --limit 50 --json displayTitle,databaseId,status,conclusion`，只认标题是 `macOS checks of <sha>` 的运行。`--branch main` 不能省：别的分支可以带着改过的 workflow 跑出同样的标题。手动启动的运行在 GitHub 上记的 commit 是当时的 `main` 最新 commit，不是它检查的那个，所以不要用 `--commit` 查。没有成功的运行时，重跑原来的那次，或手动启动：`gh workflow run macos.yml --ref main -f commit=<完整 40 位 sha>`，它只接受 `main` 上的 commit。手动启动的运行不会自动重跑。

tag 推送触发的 `npm-publish`、`image-publish`、`desktop-release` 三条工作流都结束后，运行只读检查 `npm run release:verify -- <x.y.z>`，把输出和退出码记进该版本的 ROADMAP 记录。退出 0 只表示产物齐全且彼此一致，不是测试、冒烟或验收结果；退出 1 会点名缺的那一项；退出 2 表示有查询没得到答复，稍后重跑，不能当作缺件，也不能当作就绪。三条工作流结束时 npm 尚未发布、两个 GHCR `latest` 未动、Release 仍是 draft，公开安装入口保持上一版；所以晋升前这次检查（带 `GITHUB_TOKEN` 才看得到 draft）预期退出 1，且只点名 npm，这是晋升的起点，不是残缺发布；点名其它项才需要先修。随后从 main 晋升：`gh workflow run release-promote.yml --ref main -f tag=v<x.y.z>`，读该运行的 step summary（翻了哪些指针、没翻哪些）；失败修好原因后重跑，已完成的步骤会被识别并跳过。晋升后再跑一次 `npm run release:verify -- <x.y.z>`，应退出 0，`--pointers` 全部指向新版本。细节见 [scripts/npm/RELEASE.md](scripts/npm/RELEASE.md#after-the-tag-workflows)。

## Pull request

用仓库里的 pull request 模板说明原因和验证方式。一个 pull request 只做一件事。CI 通过后再请求审阅。

向已开 pull request 的分支每 push 一次，就会触发一次 CI；除纯文档改动外都会重跑应用测试。所以每次 push 都要值得：

- push 前先跑对应的[本地检查](#提交前)，自己看一遍 diff，让评审少找到问题。
- 每条评审意见都逐条判断：真缺陷就修；建议不对、超出范围或与 [AGENTS.md](AGENTS.md) 冲突时，回复理由而不改代码，回复不需要 push。修完或回复后 resolve 该 thread（GraphQL `resolveReviewThread`）：`main` 的 ruleset 在有未 resolve 的评审 thread 时阻止所有合并，包括 auto-merge。
- 接受的修改合成一次 push。同一 ref 上进行中的 CI 会被取消，被取消的必需 job 让 `CI gate` 失败是预期行为。不要为了清掉旧 SHA 上的红叉再 push，以最新一次 push 为准。
- 不要空等 CI，继续做本地检查，或在另一个 worktree 里做其它已授权的工作。

合并前先看 `main` 最新 commit 的 `CI` 运行：它必须已经结束，且 `CI gate` 通过；运行缺失、仍在进行、被取消或 `CI gate` 未通过时不要合并。合并不等 macOS 检查：[macos.yml](.github/workflows/macos.yml)（`macOS checks`）在合并之后才对 `main` 运行，所以只在 macOS 上出现的问题要到合并后才会发现。它的失败不会让 `CI gate` 变红，因此合并前也要看 `main` 上已经结束的 `macOS checks`：只要还有没修复或回滚的真正失败，除了处理它的 PR，不要合并。较旧 commit 后来跑成功，不代表较新 commit 的失败已经解决。GitHub 没有分配 runner 的 macOS job 不算失败，[ci-rerun.yml](.github/workflows/ci-rerun.yml) 会自动重跑，每次间隔 10 分钟，最多到第 8 次 attempt；`main` 有了更新的 commit 就停止。合并已获授权且这项检查通过时，用 `gh pr merge --merge --auto`，不必等 PR 的运行结束：必需的 `CI gate` 通过、且所有评审 thread 都已 resolve 后，GitHub 自动合并。所以先完成[评审](#评审)，再打开 auto-merge。仓库未开启 auto-merge 时说明这一点，把合并留到之后，不要轮询。谁先看到 `main` 上有真正的失败（`CI` 或 macOS 检查），就先回滚或修复，再做其它合并。

### 评审

每个 pull request 合并前，都要在最终的 head commit 上完成评审：

- **所有 pull request：** 用自托管的 [PR-Agent](https://github.com/qodo-ai/pr-agent) 评审一次，再由负责合并的人读完整个 diff。
- **大节点：** 另加一次独立评审。由一个没有参与实现、上下文独立的 Claude Code subagent 来做，只给它 diff、需求和下面的要点。大节点包括：
  - 改动超过 200 行（增加加删除，不含 lockfile 和生成的文件）；
  - 改动 workflow、发布脚本或 Dockerfile，或涉及登录、凭据和安全；
  - 每次发版前，范围是上一个版本以来的全部改动。

评审后又改了代码，就对改动的部分再评审一次。评审结论写进 pull request。涉及漏洞的细节不要公开，按 [SECURITY.md](SECURITY.md) 处理。

评审要点：先看正确性、安全和约定的契约，不挑格式，也不建议改动范围之外的重构或改名。以 [AGENTS.md](AGENTS.md) 为准，下面几条是有意的约定，不是缺陷：

- `## 已定的做法`、`### 任务 1：`、`- 修改：`、`- 满足：` 等中文标记是协议约束，在英文和日文工作区里也一样。
- `verified` 且 `confirmedBy: null` 表示「提交已核对」，不表示测试通过或已验收。只有用户能设 `confirmedBy: "user"`；自动路径设置、改写或清除它才是缺陷。
- 用户的陈述、用户的决定和 agent 的推断要分开；更正要保留历史和来源。
- `docs/superpowers/` 和 `docs/reviews/` 是当时的记录，只看这次新增的内容有没有错。
- `apps/web/messages/` 的三个文件必须有相同的键。

## 问题与安全

缺陷、建议和使用问题请用 [issue 模板](https://github.com/Nema-Project/nema-room/issues/new/choose)。模板会要求系统、Node/Docker 版本、运行方式和脱敏后的错误信息。

凭证、路径越界或本地接口方面的问题先读 [SECURITY.md](SECURITY.md)，并通过 [GitHub 私密漏洞报告](https://github.com/Nema-Project/nema-room/security/advisories/new) 提交。不要在公开 issue 或 PR 提交敏感细节。read 权限的非管理员已于 2026-10-27 到达该表单；测试报告于同日关闭且未发布。修复进入 main，并在后续桌面版本中分发，不承诺维护旧发布系列。
