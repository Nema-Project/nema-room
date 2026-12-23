# Nema Room 技术参考（中文）

安装入口为 `node scripts/setup.mjs --lang zh`，适用于 Windows、macOS、Linux。下文的 `0600` / `0700` 为 POSIX 权限表述；Windows 凭证使用私有 ACL，允许当前用户、SYSTEM 和管理员，不以 Node 返回的模拟 POSIX mode 判断安全性。

安装、模型配置、平台限制与数据备份见 [中文 README](../README.zh.md)、[English](../README.en.md)、[日本語](../README.ja.md)。本文保留进阶功能、格式约束和 API 实现说明。

`@nema-project/nema` 是本仓库里的独立 npm 包，命令名是 `nema`。`@nema-project/nema@0.1.3` 已于 2026-10-27 发布到 npm，这是第一次发布。`v0.1.4` 是受信发布者（OIDC）的第一次发布，记录见 [scripts/npm/RELEASE.md](../scripts/npm/RELEASE.md)。在 Node.js ≥ 24 上按正在运行的 hub 版本安装：`npx @nema-project/nema@<hub 版本>` 或 `npm i -g @nema-project/nema@<hub 版本>`。Compose 用 `curl http://127.0.0.1:4400/api/version` 查看版本；桌面版在「应用设置 → 关于」里显示，回环地址提供 `GET /_nema/version`。`nema daemon` 的 `--hub` 默认是 `http://127.0.0.1:4400`，token 文件是 `$NEMA_DATA_DIR` 或 `~/.nema/data` 下的 `daemon-token`（hub 启动时写入；Compose 把该目录挂到容器 `/data`）。开发本仓库时仍可在源码检出里构建并链接本地 CLI。

## 知识依据与时效

每条知识有一个依据：`stated` 是用户说过的，`decided` 是用户决定的，`inferred` 是 Agent 推断的。逐字摘录（`quotes`）对团队可见。

来源超过 90 天没有确认，会标成可能过时；其他类型不会。任务中断后最多重试 3 次，第四次中断就失败，并在聊天里留下一条系统消息。崩溃留下的未提交条目，会变成作者为 `system` 的 recover 提交。

## 知识条目 tags 与格式兼容

frontmatter 的 `tags: [payment-flow, 支付]` 默认为 `[]`，非空才写入文件；摘要始终返回 `tags`。共享的 `normalizeTag` 按顺序执行 NFKC、首尾去空白、内部连续空白换成 `-`、`toLowerCase()`、字符集校验、拒绝条目 ID、码点长度校验。同一条目规范化后去重并保留首次顺序。字符集为 `^[\p{L}\p{N}][\p{L}\p{M}\p{N}_.-]*$`（Unicode）；拒绝 `^(r|d|t|q|s|g|w)-[1-9]\d*$`。上限是每个标签 32 码点、每条 8 个、每工作区 200 个不同标签。

写入严格校验，非法标签返回 400 并说明值和原因。读取宽容：非法标签丢弃，只警告文件名，不记录标签值，也不会隐藏条目。用户可以创建新标签，agent 只能复用工作区已有标签，否则 400「新 tag 需要用户先在面板里创建」。省略 `tags` 保留原值，`[]` 清空。工作区计数依赖索引；提交后的索引补记失败时可能暂时少算。

从本版本起，改写文件保留未知的顶层 frontmatter 键及其 YAML 值，不校验、不进入摘要；已知键被省略时不会从旧文件恢复。YAML 日期按解析后的同一时刻保留，不保证原文本拼写。这不能修复已经发布的旧版本：降级后旧 hub 改写条目仍会删除 tags，Git 历史可供手动恢复。

迁移 `021_entry_index_tags.sql` 给 `entry_index` 增加可空 `tags text[]`、`tags_indexed_at timestamptz`。`indexEntry` 用同一个时间戳写 `updated_at` 与 `tags_indexed_at`。Room 与 UI 的 upsert 在仓库锁释放前补记索引；索引失败只记错误，不改变已提交写入的成功响应。启动在恢复未提交条目后选择 `tags_indexed_at is null or tags_indexed_at < updated_at` 的工作区，读文件回填：成功解析的条目按文件标签更新并刷新时间戳；文件路径仍存在但无法读取或解析的条目保留原标签和时间戳，下次启动重试；文件已不存在的过期索引行清空标签为 `[]` 并刷新时间戳，不再保持过期。文件清单扫描不解析内容，使用与条目读取相同的类型目录、`.md` 筛选和开发包 spec/plan 排除规则；缺失的类型目录（`ENOENT`）视为空；任一类型目录因非缺失错误无法列出时，扫描不完整，跳过整个工作区并记警告，保留所有原标签和时间戳。回填可重复，一个工作区失败只记警告，不阻止其他工作区启动。这两列不进入快照，知识 Git bundle 保留文件标签，导入后由回填恢复派生列。

prompt 的 `# 现有条目索引` 后先列 `# 现有 tags` 词表，按有效条目数降序、标签字典序排列，整个词表段最多 2048 UTF-8 字节；完整标签放不下时写 ` …（另有 N 个，用 list_entries 查看）`。有效索引行追加 ` | tags: a, b`，每行最多 96 字节，超出以 ` +N` 表示。全部标注最多 4096 字节，从最近的最后一行向前分配，较早行不足时省略标注。任何标签省略都会显示「部分条目的 tags 未列出，用 list_entries 或 read_entry 查看」。无标签时 prompt 逐字节不变，编辑消息的被引用条目列表仍用原索引行。

分享公开投影只在非空时添加 `tags`，未标记条目的响应保持原样。分享页 `?tag=` 先规范化再在服务端筛选；无效或未知标签显示空结果，标签链接不发客户端请求。新 CLI 对带 tags 的写入响应检查 `entry.tags` 是否存在；旧 hub 缺少此字段时工具结果提示「hub 不支持 tags，tags 未写入」。

## Code repositories and plugins

在 workspace 设置里绑定仓库。daemon 在线时会检查这条路径并建立索引。Graphify 是可选组件，不在安装包里：首次用到图功能时经确认后下载到 `~/.nema/runtime/graphify/<lock-hash>/`，按 Nema 自带的锁校验 SHA-256 与大小后才启用；也可以离线导入 `.nema-component` 包，或用 `nema components install graphify` 安装。未注入路径时，先认 `NEMA_GRAPHIFY_BIN`（自管的 Graphify 优先），否则用已安装的组件；旧版安装包里残留的 `tools/graphify/` 只在没有组件时作后备。不从 PATH 查找。组件是锁定的 CPython 3.11.18 和 graphifyy 0.9.95，启动器只用相对路径。打包的解释器是 `python/bin/python3.11`。Tree-sitter 语法保留 JavaScript、TypeScript、TSX、Python、Go、Rust、Java、C、C++、C#、Ruby、PHP、Swift、Kotlin、Bash 和 JSON。这个锁定版本没有 YAML、TOML、HTML、CSS、Markdown 的语法包。缺语法时跳过该文件并警告，提取仍会结束。缺失时 doctor 显示未安装及安装办法，插件页指向应用设置 → 组件或 `nema components install graphify`。

Nema 读的是 `origin/<main>`，不是你当前检出的文件。daemon 不按时钟 fetch。绑定仓库时建一次索引。一次任务第一次调用代码函数时，才对这个仓库执行 `git fetch`，不改动工作区，也不动本地分支。同一次任务里之后的调用沿用这一次的结果。编码 Agent 的钩子仍可通过 `repo.tick` 立刻检查这一个仓库。空闲时不拉取。

graphify 不直接扫检出目录。它在一份私有快照上工作，目录是 `<nema home>/ws/<workspace id>/graphify/<repo id>`。Web / Compose 的 home 是 `~/.nema`，桌面应用是 `~/.nema/desktop`。

绑定仓库之后，Agent 可以使用这些函数：`code__search`、`code__explain`、`code__path`、`code__read`、`code__changes`。

Agent 读到的代码片段会随请求发送给模型服务商（OpenAI / Anthropic）。

### 启用、停用与卸载扩展

插件页分「已安装」和「发现与安装」两部分：安装状态不是 `absent` 的记录（包括安装失败的）在「已安装」，安装被取消后留下的 `absent` 记录在「发现与安装」，旁边是「安装 Skill」入口。类型筛选（全部 / Skills / MCP / 插件）按记录的 `kind` 过滤，搜索不区分大小写地匹配 `name`、`summary`、`source`、`id` 和 `provenance.repository`。两者都只在页面里过滤 `GET /api/extensions` 已经返回的列表，不发新请求。「在这台电脑上找到」的结果也按同一筛选和搜索过滤（搜索匹配 `name`、`description`、`path`、`id`；类型不是全部或 Skills 时不显示）；只要那里有匹配，就不显示「没有匹配的扩展」。

「在这台电脑上找到」调用 `GET /api/extensions/discover`（daemon RPC `extensions.discover`）：只列 `~/.claude/skills`、`~/.codex/skills`、`~/.agents/skills` 下一层的非隐藏文件夹，每项给出真实路径、位置、front matter 的 name 和 description、推导出的 id、是否已接入（有 `external` 记录的 `externalPath` 等于这个真实路径；已接入的文件夹即使之后 `SKILL.md` 出了问题也仍标为已接入，同时给出 `problem`），以及无法接入时的 `problem`（`missing-frontmatter`、`invalid-id`、`bundled-id`、`id-taken`、`outside-location`、`too-large`、`unreadable`）。某个 `SKILL.md` 打不开、文件夹本身无权进入、或链接的目标存在但无法访问时，只把那一项标成 `unreadable`（悬空链接不列出），其余照常列出；位置存在但无法列出内容，或因上级文件夹无权进入而无法查看时，该位置带 `unreadable: true`（只有路径不存在或不是文件夹才是 `found: false`），页面会说明读不了，而不是显示为空。指向所在位置之外的链接只列出、不读取；`SKILL.md` 是指向文件夹外的链接时同样不读取。最多列 200 项；每个位置最多读 2000 个目录项（隐藏项和普通文件也计入），超出任一上限时 `truncated` 为 true。

「接入」调用 `POST /api/extensions/attach`，请求体 `{ "path": "<绝对路径>" }`；hub 只接受 POSIX 或 Windows 绝对路径，其余是 400。路径原样转发，不去掉首尾空格。daemon（`extensions.attach`）解析真实路径，读 `SKILL.md`，写入 `provision: "external"`、`installState: "installed"`、`useState: "enabled"`、`revision: "local"`、`source` 和 `externalPath` 都是真实路径的记录，不复制文件。同一真实路径已接入时拒绝，错误为 `already attached: <路径>`；id 已被任何记录占用、不是文件夹或缺少 front matter 等情况也拒绝，错误消息以 `: <problem>` 结尾（`not-a-folder` 只会在这里出现）。hub 把这些拒绝作为请求错误返回：已接入或 `id-taken` 是 409，其他 `problem` 是 422，路径不是绝对路径是 400；daemon 未连接仍是 503，其余仍是 502。

「修复」调用 `POST /api/extensions/<id>/repair`（`extensions.repair`），只接受内置项。`code` 运行随包 Graphify 的 `--version` 检查：通过记为 `ready`；找不到程序记为 `missing-dependency` 和 `bundled-runtime-missing`；能找到但运行失败记为 `damaged` 和 `bundled-runtime-damaged`。`github` 询问 GitHub CLI：没装记为 `missing-dependency` 和 `github-cli-missing`；没登录 github.com 记为 `missing-dependency` 和 `github-cli-signed-out`；`gh` 能找到但检查本身没能完成（版本检查失败；登录状态查询出错，且既没有输出 JSON 也没有说「not logged in」；或输出无法解析）记为 `damaged` 和 `github-cli-damaged`，不当成没装或没登录。其他内置项记为 `ready`。`checkedAt` 取检查开始的时间。同一项同一时间只跑一次检查：检查进行中再点「修复」，会共用这次检查的结果，不会排队再跑一次；hub 等待 `extensions.repair` 最多 90 秒；存储时不比较时间，系统时钟回拨也不会让新结果被丢掉。结果和 `checkedAt` 存在 `index.json` 的覆盖行里；只有带合法 `checkedAt`（daemon 写入的 `toISOString()` 格式，且是真实存在的日期）、且 `availability` 是合法值、`error` 是字符串或 null 的覆盖行，才会替换种子的 `availability` 和 `error`，启停开关会保留它。daemon 离线时 hub 读磁盘索引也按同一规则。

插件页每个扩展右侧有一个「停用」或「启用」按钮，改动立刻生效，不需要重启 daemon。这个开关是整台安装的，不是某个 workspace 的；workspace 里另有一套插件开关，两者都要开才可用。

- **停用后，这个扩展的函数不再出现在 Agent 的工具清单里。** 新建的任务直接看不到它们，正在跑的任务在下一次取工具清单时也会少掉这些函数。直接调用一个已停用的函数会被拒绝（`403`，报「函数 X 未在本 workspace 开启」），不会落到 daemon 去执行。
- **内置扩展只记下你的选择，不改出厂定义。** 停用 `code` 之类随包附带的扩展时，`<nema home>/extensions/index.json` 里只存一行覆盖记录，出厂的名称、说明、函数列表都不动；再点启用就是删掉这行覆盖。
- **托管和外部扩展的启停状态记在各自那条记录上。** 这两个状态写在同一个索引文件里，所以 daemon 停着的时候页面仍然读得到你上次的选择，不会退回成「全部启用」。
- **索引文件整份替换。** 写入先落到同目录的临时文件、刷盘，再改名覆盖，所以中途断电或崩溃只会留下旧版本或新版本，不会留下写了一半的 JSON。

**卸载按扩展的来源分三类，页面上不会越界。** 启停、安装、卸载是三件独立的事，各有各的规则；插件页只能启停和卸载，安装走 CLI 或安装流程自己的暂存规则。卸载按钮要按两次：第一下只在那一行展开确认和取消，第二下才真的执行。

| 来源 | 页面按钮 | 实际发生的事 |
| --- | --- | --- |
| 内置（`bundled`） | 没有卸载按钮 | daemon 明确拒绝（`bundled extensions cannot be removed`），内置扩展只能启停 |
| 托管（`managed`，Nema 自己装的） | 「卸载」→「确认卸载」 | 删掉 `<nema home>/extensions/extensions/<id>` 目录，并从索引里移除这条记录 |
| 外部（`external`，在 Nema 外发现的） | 「移出列表」→「确认移出」 | 只从 `index.json` 移除记录，原件和 `externalPath` 指向的目录原样保留 |

- **托管扩展的目录只在确认属于 Nema 时才删。** 真路径必须落在 `extensions/` 里，且不能是符号链接；指向外面的一律报错、不删。
- **外部扩展永远不动文件。** 移出之后它只是不再出现在插件页和工具清单里，想看回来重新接入即可。
- **卸载走 `DELETE /api/extensions/:id`，返回 `{ id, removed }`。** `removed` 是 `"managed"` 或 `"external"`，页面据此知道删掉的是目录还是只摘了记录。daemon 不在线是 `503`，其它 daemon 拒绝是 `502`，错误体保留原始消息。

### 解析 Skill 安装来源

安装 Skill 的第一步是把贴进来的来源解析成一个固定提交，再列出那个提交里有哪些 Skill。这一步只预览，不写记录、不建目录，通过 `POST /api/extensions/resolve`（请求体 `{ "source": "..." }`）调用；真正安装见下一节。插件页顶部的「安装 Skill」走的就是这两个接口。

| 写法 | 例子 | 解析结果 |
| --- | --- | --- |
| GitHub 仓库 | `https://github.com/acme/skills`、`github.com/acme/skills`、`acme/skills` | 仓库默认分支，找整个仓库里的 `SKILL.md` |
| 仓库子目录 | `https://github.com/acme/skills/tree/v2/skills/pdf` | 指定的分支、标签或提交，只找这个目录下的 `SKILL.md` |
| 单个 `SKILL.md` | `https://github.com/acme/skills/blob/main/skills/pdf/SKILL.md` | 只取链接指向的这一个 `SKILL.md`，下面嵌套的 Skill 不算 |
| skills.sh 页面 | `https://skills.sh/acme/skills/pdf` | skills.sh 背后的 GitHub 仓库，只留名字是 `pdf` 的那个 Skill |

- **分支名里带 `/` 也能认。** 链接本身分不清 `tree/feature/x/skills` 是分支 `feature` 加目录 `x/skills`，还是分支 `feature/x` 加目录 `skills`；daemon 先按最短的分支名查，GitHub 不认识就逐段加长。
- **分支只读一次。** daemon 先把分支或标签换成 40 位提交，之后读文件列表和每个 `SKILL.md` 都只用这个提交，所以预览期间分支被推了新提交，看到的内容也不会变。
- **每个 Skill 带名称、说明、目录和摘要。** 名称和说明取自 `SKILL.md` 开头的 front matter；摘要是这个 `SKILL.md` 在该提交里的 Git blob SHA-1。预览同时给出仓库许可证（GitHub 报告的 SPDX 标识，没有就是 `null`）和每个 Skill 将安装到的目录 `<nema home>/extensions/extensions/<id>`。
- **装不了的会标出来，不会悄悄跳过。** 缺 front matter（`missing-frontmatter`）、名字转不成合法 id（`invalid-id`）、和内置扩展同名（`bundled-id`）、和同一来源里另一个 Skill 转成同一个 id（`duplicate-id`，两个都不让装，免得装进同一个目录）、或 `SKILL.md` 超过 256 KiB（`too-large`，不下载）的 Skill 照样列出，但 `id` 为 `null`。整仓预览最多列 50 个，超出时 `truncated` 为 `true`。
- **skills.sh 页面只对应一个 Skill。** 依次按名称、id、目录名匹配，取第一个有结果的那一档；同一档匹配到两个以上就报「ambiguous」，不替你挑。
- **托管记录必须钉在提交上。** 来源是 GitHub 的托管扩展，`revision` 必须是 40 位提交，`source` 必须是指向同一个提交的 `tree` 链接；写成分支名、或两处提交对不上的记录会被拒绝。记录另带 `provenance`：仓库、提交、目录、`SKILL.md` 摘要和许可证。
- **不支持的写法在 hub 就拒绝（`400`），不会发出任何网络请求。** 只接受 `https` 的 github.com 和 skills.sh 地址，带账号密码、端口、查询参数、`..` 或编码过的路径一律不认。GitHub 那边的问题（仓库不存在、分支不存在、触发频率限制、45 秒没有回应）由 daemon 报出，hub 返回 `502` 并保留原始消息；daemon 不在线是 `503`。
- **目前不带 GitHub 登录。** 解析走 GitHub 的公开接口，只支持公开仓库，并受未登录的频率限制约束。

### 安装 Skill

插件页顶部的「安装 Skill」：贴入来源、点「预览」、对某个 Skill 点「安装」。页面每秒查询一次任务状态，显示「安装中 已完成/总数」和「取消安装」；失败的托管扩展那一行显示失败原因和「重试安装」。关掉页面只停止查询，daemon 里的安装照常进行。

聊天里的安装入口走同一个服务。Agent 有一个 Room 函数 `offer_skill_install`（参数 `source`，可选 `path`），对应 `POST /room/extensions/offer`：hub 调用同一个 `extensions.resolveSource` 固定提交，挑出一个能装的 Skill，记成这个任务的安装提议，并告诉 Agent「没有安装任何东西」。来源里有多个能装的 Skill 而没给 `path` 时返回 409 并列出各个路径；不支持的来源写法和插件页预览一样返回 400，且不会联系 daemon；已安装或有问题的 Skill 不提议；同一个回复里同一个扩展 id 只能对应一个来源，换来源再提议返回 409；一个任务最多提议 5 个。提议在任务行锁下写入：任务已经结束（回复已保存）时再提议返回 409，所以提议要么在回复里，要么被拒绝。只有用户消息触发的任务能提议，系统请求和上报触发的任务一律 403，且不会联系 daemon。回复保存时，提议写进这条回复的 `meta.skillOffers`，聊天里显示为卡片；用户点「安装」时，页面把卡片上的来源、提交和目录原样发给下面的 `POST /api/extensions/install`。Agent 没有任何能直接安装的函数。

预览之后，把预览里的来源、提交和 Skill 目录原样交回去安装：`POST /api/extensions/install`，请求体 `{ "source": "...", "commit": "<40 位提交>", "path": "skills/pdf" }`（仓库根目录的 Skill 用 `"."`）。daemon 按这个提交重新核对一遍，只装这一个目录，不会换成分支上更新的提交。

| 接口 | 作用 |
| --- | --- |
| `POST /api/extensions/install` | 写入 `installing` 记录后立刻返回任务，下载在后台继续 |
| `GET /api/extensions/:id/install` | 任务状态：`running` / `installed` / `failed` / `cancelled`，带已写入文件数 `done` / `total` 和失败原因 `error` |
| `POST /api/extensions/:id/install/cancel` | 取消正在下载的安装，删掉已下载的部分，记录变为 `absent` |
| `POST /api/extensions/:id/install/retry` | 按记录里保存的仓库、提交和目录重新安装，失败、取消、被中断的都能重试 |

- **只下载所选目录，逐个校验。** 文件列表和每个文件都按固定提交读取；每个文件下载后算 Git blob SHA-1，跟提交里的记录对不上就整体失败。
- **先检查再批量下载。** 核对提交时只读所选 `SKILL.md`（不超过 256 KiB，只解析 front matter）；其余文件下载前先按文件列表检查：目录里有符号链接、子模块、在某个平台上不安全的文件名（`\`、`:`、`*`、`?`、`"`、`<`、`>`、`|`、控制字符、`.`、`..`、Windows 设备名如 `CON`、`nul.txt`、`COM1`，以及以点或空格结尾的名字）、只差大小写的两个文件名、单个文件超过 5 MiB、超过 500 个文件或总量超过 20 MiB，都直接失败，其余文件一个都不下载。
- **可执行位跟着 Git 走。** Git 里标为可执行（`100755`）的文件装好后仍可执行，其它文件不带可执行位。
- **原子激活。** 文件先写进 `<nema home>/extensions/staging/<id>-*`，全部校验通过后才换进 `<nema home>/extensions/extensions/<id>`；失败或取消时删掉暂存和半成品目录，不留下装了一半的扩展。
- **同一个扩展同一时间只装一次。** 从接受安装或重试的那一刻起，到清理完成为止（包括已经点了取消、还在收尾的时候），再装、重试或卸载都会被拒绝；已经装好的不会被重装覆盖，更新另做。
- **启停选择不会被安装覆盖。** 安装过程中停用、或者对一个停用的失败安装点重试，装好后仍是停用。
- **记录带来源信息。** 装好的托管记录 `revision` 是提交，`source` 是指向该提交的 `tree` 链接，`provenance` 存仓库、提交、目录、`SKILL.md` 摘要和许可证。
- **daemon 重启后不会留着「安装中」。** 启动时清空暂存目录，把仍是 `installing` 的记录改成 `failed`（`interrupted: the daemon stopped before the install finished`）并删掉半成品（包括激活时复制了一半的 `.<id>.incoming`），之后可以直接重试。
- 下载 10 分钟没完成按失败处理。请求格式不对（提交不是 40 位、目录缺失或不安全、来源不支持）在 hub 返回 `400`；GitHub 或 daemon 的拒绝返回 `502` 并保留原始消息，daemon 不在线是 `503`。


### MCP 服务器

托管的 MCP 记录是 `kind: "mcp"`、`provision: "managed"`、`source` 为 `mcp:stdio` 或 `mcp:http` 的扩展记录。配置存在 `<nema home>/extensions/mcp/<id>/mcp.json`，`revision` 是它的摘要；凭据存在 `<nema home>/secrets/mcp/<id>/<REF>`，macOS/Linux 上是 `0600`，Windows 上是私有 ACL（D-1）。配置里只有引用：凭据位置（名字含 `token`、`secret`、`password`、`passwd`、`key`、`auth`、`cookie`、`session`、`credential`，或请求头 `authorization`、`proxy-authorization`、`cookie`）必须是 `{ "secret": "REF" }` 或 `{ "env": "VAR" }`，`--token VALUE` 这种把凭据放进参数的写法也拒绝；`PATH`、`HOME`、`USERPROFILE` 不能覆盖。HTTP 地址必须是 https，明文 http 只允许 127.0.0.1、::1、localhost。错误消息只提字段名，不带值。

hub 路由（都转发给 daemon，只有 daemon 写 `index.json` 和 `mcp.json`）：

| 路由 | daemon RPC | 说明 |
| --- | --- | --- |
| `POST /api/extensions/mcp` | `extensions.mcp.save` | 请求体 `{ id, name, config, create? }`，hub 先校验配置，不合法 400；`create: true` 时 id 已存在返回 409 `MCP server <id> already exists`（`nema mcp add` 和插件页的添加都这样发）；`create: false` 是编辑，记录已不存在时返回 404，不会把已卸载的服务器重新建出来（`nema mcp edit` 和插件页的编辑都这样发）；`cwd` 必须是绝对路径，保存时就拒绝相对路径；运行中的服务器先停止。命令、参数、`cwd` 或地址变了会删掉已存凭据，不再被引用的凭据也会删掉 |
| `GET /api/extensions/<id>/mcp` | `extensions.mcp.get` | 配置和 `secrets: [{ name, configured }]`，从不返回凭据值 |
| `GET /api/extensions/<id>/mcp/status` | `extensions.mcp.status` | `{ connection, server, tools: [{ name, schemaDigest }], lastError }` |
| `POST /api/extensions/<id>/mcp/start`、`…/stop` | `extensions.mcp.start` / `stop` | 请求体 `{}`；停用的记录不能启动（409），配置损坏也是 409。stop 会让在它之前发出、还在排队的 start 不再启动；`nema mcp start` 在没连上时以非零状态退出 |
| `PUT /api/extensions/<id>/mcp/secrets/<REF>` | `extensions.mcp.setSecret` | 请求体 `{ "value": "…" }`，只写不读（D-2）；运行中的服务器用新值重启 |
| `DELETE /api/extensions/<id>/mcp/secrets/<REF>` | `extensions.mcp.clearSecret` | 删除凭据；运行中的服务器重启 |

daemon 未连接 503，记录不存在 404（`status`、`stop` 也一样，不会把不存在的 id 报成未连接），停用 / 不是 MCP / 配置损坏 409，请求或配置不合法 400，其余 502。`GET /api/extensions` 里的 MCP 记录多一个 `mcp` 字段（`transport`、`connection`、`server`、`tools`、`secrets`、`lastError`）。所有部署（包括 Compose）都能通过 hub 修改 MCP 配置（D-4）；桌面应用的 `/api/*` 需要应用内登录，所以 `nema mcp add/edit/start/stop/status/list` 在那里会得到 401，并提示改用插件页。`nema mcp secret set|clear` 直接写 `secrets/mcp`，不经过 hub；加 `--desktop` 时写桌面应用的 `~/.nema/desktop/secrets/mcp`。`secret set` 只去掉行尾换行，读完标准输入后会再核对一次配置摘要和引用，配置在此期间变了就不写。

stdio 服务器直接启动程序，不经过 shell。环境只有 daemon 的 `PATH`、指向私有目录 `<nema home>/run/mcp/<id>/home` 的 `HOME`（Windows 上还有同一目录的 `USERPROFILE`，以及 `SystemRoot`、`ComSpec`、`PATHEXT`、`TEMP`、`TMP`），加上配置里的变量，不继承 daemon 的其他环境变量；未设置 `cwd` 时工作目录也是这个私有目录。macOS/Linux 上停止时结束整个进程组；Windows 上 stdio 服务器只能在桌面应用里启动，由它的托管子进程范围清理进程树，Web / Compose 的 Windows daemon 会拒绝启动。daemon 退出时停掉所有 MCP 服务器：`nema daemon` 收到 SIGINT、SIGTERM 或 SIGHUP 时先关闭（停掉 MCP 服务器和运行中的任务）再以 0 退出，关闭失败或超过 15 秒以 1 退出，第二个信号立即以 130 退出。macOS/Linux 上（桌面应用之外）每个运行中的 stdio 服务器记录在 `<nema home>/run/mcp/<id>/server.json`（服务器的 pid 和启动标识，以及写记录的 daemon 的 pid 和启动标识，0600；启动标识在 Linux 上是 `/proc/<pid>/stat` 的启动时钟滴答数，macOS 上是绝对路径 `/bin/ps` 给出的启动时间加完整命令行）；记录写不进去时服务器不会启动，那一行显示原因。daemon 被强制结束后，下一个 daemon 在任何 MCP 启动之前检查这些记录：写记录的 daemon 仍在运行的跳过；pid 仍存活且启动标识一致的，或主进程已退出但进程组还有进程的，对整个进程组先 SIGTERM、2 秒后 SIGKILL，结束后才删除记录，并在该服务器的 `lastError` 写明已停掉上一个 daemon 遗留的副本；启动标识一时读不到的保留记录，下次启动再查；pid 已属于别的进程的只删除记录。`extensions.list` 和 daemon 关闭都会等这次检查结束；检查本身失败时，这个 daemon 里的 MCP 启动都会报错，直到修复后重启 daemon。不会自动重新启动任何服务器。stdio 服务器的主进程退出时（不等继承的管道关闭），其进程组里剩下的进程也会被结束。daemon 启动时检查记录：配置缺失或被改动的记为 `damaged`，没有记录的凭据目录和配置里已不再引用的凭据都会删掉，不会自动启动任何服务器。`damaged` 的记录在插件页上「启动」不可用，`GET …/mcp` 返回 409；「编辑」直接打开同一 id 的空表单，重新保存即恢复为 `ready`（目标视为已变，旧凭据会删掉），「卸载」则删除记录、目录和凭据。停用或卸载一个 MCP 记录会先把它停掉。

HTTP 服务器不跟随重定向；服务器返回 401 或 403 时连接状态是 `needs-login`（「需要登录」）。

本版本 MCP 服务器的工具不会出现在 Agent 的工具清单里（D-3），页面只列出它们的名字。

## Code diagrams

**绑定时画架构图。** 新绑定一个仓库后，hub 会自动排一个系统任务，为这个仓库画一张 `architecture` 图。每个新绑定的仓库只画这一次；解绑后重新绑定，会再画一次。

**其他类型在聊天里要。** workflow、sequence、data-flow、ERD 等其他类型不会自动画。需要时在聊天里请 Agent 画，它用 `code__` 函数读代码，再用 `diagram__save` 保存。

**JSON 在 git 里，HTML 按需渲染。** 每张图是一条 `diagram` 条目（编号 `G-n`），存成知识库里的 `diagrams/G-n.md` 和 archify JSON `diagrams/G-n.json`，跟其他知识一起版本化。hub 保存前用 archify 校验 JSON，不通过就把诊断信息还给 Agent 让它修，不写入 git。HTML 在打开时由 hub 渲染，不提交；返回时带严格的 `Content-Security-Policy`。在知识面板的「代码图」分组里点开，图在新窗口里显示。

**「可能过时」标记。** 仓库的 main 分支移动后，如果改动的文件落在某张图节点对应的路径里，这张图会被标成「可能过时」。没碰到图上路径的改动不会标记。图不会自动重画。

**更新按钮。** 在图的详情里点「更新」，hub 排一个系统任务，让 Agent 读旧图、看自画图那次提交以来的改动，只改受影响的节点和连线（编号不变）。也可以直接在聊天里要求更新。

**vendored archify。** 渲染和校验用的是仓库里的 `vendor/archify/`，当前是 archify v3.2.0（提交 `208acba`），纯 Node 运行，不联网。升级时：克隆新 tag，替换 `vendor/archify/` 里的目录，更新 `vendor/archify/VENDORED.md` 里的 tag、提交和日期，再跑 `npx vitest run apps/hub/test/archify.test.ts`。已经存下的图不用改：HTML 不落盘，重启 hub 后再打开，就用新版本重新渲染。

## Claude Code / OpenCode 代理环境

`config.json` 的可选字段 `proxyEnv: "off" | "forward"` 同时作用于 Claude Code 与 OpenCode 的运行，默认（含缺省）为 `off`；`nema config set proxyEnv forward` 只从 daemon 环境转发 `HTTP_PROXY HTTPS_PROXY ALL_PROXY NO_PROXY http_proxy https_proxy all_proxy no_proxy`，POSIX 精确匹配，Windows 不区分大小写且保留原始名称，不转发 CA 变量。`config set proxyEnv off` 删除该键；降级前必须这样做或手动删除，否则旧版严格 schema 会拒绝该键，连显式的 `"off"` 也不兼容。以下错误文本分类只适用于 Claude Code：失败的 stream-json `result` 文本匹配 `Unable to connect to API`、`Connection error` 或独立的 `ECONNREFUSED|ECONNRESET|ETIMEDOUT|EPROTO|ENOTFOUND|EAI_AGAIN`（不区分大小写）时，返回固定的 API 连接失败消息：off 提示开启转发，forward 提示检查代理、NO_PROXY 与网络，不回显原始文本或 stderr。401、429、5xx、无连接错误文本的 `error_max_turns` 仍用通用失败消息；仅 stderr 报错、init 前退出及 onClose 路径不在此分类范围内。此分类不证明真实代理可用；桌面设置不提供该选项。

## Coding agent reports

编码 Agent（Claude Code、Codex）做完活后，可以把结果报给 Nema。Nema 不用模型，只用 git 核对这份上报，再跟踪每条需求的实现状态。

**安装 / 卸载。**

```bash
nema report install --agent claude     # 写入 ~/.claude/settings.json 和 ~/.claude/skills/nema-report/
nema report install --agent codex      # 写入 ~/.codex/hooks.json 和 ~/.agents/skills/nema-report/
nema report uninstall --agent claude   # 只删 Nema 自己的 hook 条目和 skill
```

安装会在 `Stop` 和 `SessionEnd` 上各加一条 hook，执行 `nema report hook`，并装一个 `nema-report` skill。配置文件里已有的其他 hook（比如 Orca 的）原样保留，顺序也不变。卸载只删 Nema 的条目；`~/.nema/report-token` 留着。

**hook 发什么。** 只发 `agent`、`cwd`、git common dir、分支名、HEAD 的 sha、时间和 session id，别的都不发。Agent 的 hook 数据里还有对话记录路径、提示词等，这些不读、不存、也不转发。hub 用 git common dir 找到绑定的仓库，所以在 `git worktree` 或子目录里工作也能对上；单独 clone 的另一份不算同一个仓库。没绑定到未归档 workspace 的仓库，hub 直接丢弃，什么也不存。hub 不在线时，hook 写进 `~/.nema/report-spool.jsonl`（0600，上限 5 MB，超过 7 天的行丢弃），下次发送成功时按顺序补发。hook 失败不会让 Agent 出错，也不往标准输出写任何东西。

**`nema report` 用法。** skill 会让 Agent 在仓库里跑：

```bash
nema report --summary "实现了流式输出" --commits abc1234,def5678 --entries R-7,D-12 --files src/stream.ts
echo '{"summary":"…","commits":["abc1234"]}' | nema report --json
```

进行中的工作也可以先上报：加 `--progress in_progress`，或在 `--json` 里写 `"progress":"in_progress"`（不写就是 `completed`）。进行中上报可以没有提交；没有提交时不做提交核对，消息上会写明「这次没有做提交核对」。有提交时照常核对，但不会推进开发包任务，也不会排整理任务；完成后再发一条 `completed` 上报（至少一个提交）。

```bash
nema report --progress in_progress --summary "先接好流式接口"
```

上报会变成聊天里的一条 `report` 消息。daemon 核对三件事：提交存在；提交在主分支上；声称改过的文件确实被这些提交改过（多改了别的文件没关系，merge 提交不算，改名按新路径算）。核对完，hub 排一个整理任务。

**声称和观察分开存。** `--json` 里还可以带 Agent 自己的说法：`branch`、`pr`、`headSha`、`ci`、`verified`、`notVerified`、`blockers`。它们原样存在 `messages.meta.report` 里，之后不改写。hub 自己读到的东西各存一个键，各自替换、互不覆盖：`check` 是 git 核对（替换时旧的三项结果记进 `checkHistory`）；`authors` 是这些提交的作者和提交者（只是提交元数据，不允许也不拒绝任何东西，读失败就不写这个键）；`github` 是对声称的 PR 的一次读取。`report.verified` 是 Agent 的说法，不是测试通过，也不是验收。

**GitHub 观察。** 上报带了 `pr`，hub 读一次那个 PR 的 head 和一页（最多 100 条）check run，结果放在 `github.current`，`source` 是 `github-plugin-read`。只有在本 workspace 开着 GitHub 插件、`gh` 已安装并登录、上报所在仓库有唯一一个 GitHub remote 时才读；只读这个仓库，不去别的仓库找。不带 `pr` 时记为 `not_requested`；该读却没读到时记为 `unavailable`。读到的 head 和上报声称的 `headSha` 不同，会标成不一致，但不改上报。之后主分支移动、还没合入的上报重新核对时，会再读一次；新的一次替换 `current`，旧的放进 `github.history`。新的一次读失败时，`current` 是一份新的「读不到」，不沿用上一次的 head 或 check run。hub 不轮询 GitHub。check run 只是读到的记录：v1 不据此得出测试已通过，失败的 check run 也不会把任务或需求改成 `mismatch`。上报和 GitHub 读取都不写 `evidence_events`，也不写 `sourceRefs`。`checkHistory` 和 `github.history` 只记这一条上报自己的观察被替换过，不能用来回答需求第一次偏离是什么时候。

**`reasonCode`。** 没有读到时，`github.current` 用 `reasonCode` 写明原因，只有这九种：`plugin_disabled`（插件没开）、`gh_unavailable`（没有 gh）、`gh_logged_out`（gh 没登录）、`remote_missing`（仓库没有 GitHub remote）、`remote_not_unique`（GitHub remote 不止一个）、`out_of_scope`（这个仓库里读不到这个 PR）、`timeout`（超时）、`http_error`（请求失败）、`invalid_response`（返回的内容不对）。不管哪种，上报本身都照常收下。

**三种状态。** 需求条目的 `implementation` 有三种：

- `reported`：已上报，还没核对通过（比如提交还没合入主分支，证据写着「尚未合入主分支」）。
- `verified`：分两种，看 `confirmedBy`。`confirmedBy` 为空表示「提交已核对」：所引的提交存在、在主分支上（或 patch-id 相同）、改过上报声称的文件。这不是需求的全部验收条件，也不是测试通过。`confirmedBy` 为 `user` 表示你在界面上确认过，这才是验收。
- `mismatch`：上报和代码对不上，比如提交不存在，或声称的文件没被改过。

Agent 只能在引用的上报核对通过时写 `verified`，而且不能写 `confirmedBy`。证据可以按上报分组写进 `reportEvidence`：每组一条上报和它的提交，`evidence.commits` 的每个提交都要落在某个核对通过的组里。没有 `reportEvidence` 时，仍按单条 `reportMessageId` 校验：那条上报核对通过，所有提交都在它的提交里。

**你确认过的验收不会被自动清除。** 上报、重新核对、开发包完成都不会把 `confirmedBy: user` 改回空，Agent 改写它会被拒绝（原样重复不算改写）。你可以确认一条「提交已核对」但还没人确认的需求。之后你确认时引用的上报，核对结果变了（通过变失败，或通过的提交和你确认的对不上），hub 只在需求上加一个「需要复审」标记（`acceptanceReview`），验收仍在，你可以再确认一次。

**界面上怎么分。** 需求的标签分两种：你确认过的显示「验收已确认」；没有你的确认、但它引用的每条上报核对都通过时，显示「提交已核对」，旁边写明只指这些提交。`verified` 但引用的上报没有全部通过，就不显示这个标签。确认按钮在 `reported`、`mismatch`，以及「提交已核对」但还没人确认时出现；有「需要复审」标记时，同一个按钮叫「仍确认」，按下只清掉这个标记，不改状态。开发包任务里，你确认的任务显示「任务已完成并确认」，不是需求的验收。聊天里的上报分成「agent 声称」和「hub 核实」两块：声称块是 Agent 的原话（agent 名字不是已认证的身份）；核实块是 git 三项、提交作者和 GitHub 读取，失败的 check run 标红。读接口在返回时给需求附上 `evidence.reports`（每条引用的上报是否核对通过），给开发包任务附上 `reportPassed`；这两项不写进知识文件。

**「做完」= 在 `origin/<main>` 上。** 没有 origin 时看本地 main。上报的提交是主分支的祖先，就算合入。之后主分支每移动一次，还没合入的上报会重新核对，通过后变成 `verified`。

**squash 合并。** squash 之后原提交不是主分支的祖先。只要主分支上有一个提交的 `git patch-id --stable` 和这些提交合起来的 patch-id 相同，也算合入。

**30 分钟兜底。** 主分支相对上次记下的提交发生变化时，才会留下一条移动记录。这发生在绑定之后的刷新里：任务第一次读代码，或钩子触发 `repo.tick`。空闲时不去 fetch，也就没有新记录。hub 每 5 分钟查看已经记下、并且超过 30 分钟还没处理的移动。如果这段范围里有提交没有任何上报覆盖，hub 排一个系统任务，列出这些提交，让 Agent 用 `code__changes` / `code__read` 判断它们对应哪些需求。

**推断出来的要你确认。** 仅凭代码推断出的关联，只会标成 `reported`，并注明是推断的。Agent 不能把它设成 `verified`，要你在界面上确认后才会变成 verified。

## Work packages

开发包把你选好的需求变成「一份 spec + 一份 plan」，交给编码 Agent 去做，再用上报推进状态直到完成。

**生成。** 在知识面板里选一条或几条 `active` 的需求，点「生成开发包」（要先绑定代码仓库，并开着 `superpowers` 插件）。hub 新建一条 `workpackage` 条目（编号 `W-n`，存成知识库里的 `W-n.md`、`W-n.spec.md`、`W-n.plan.md`），并排一个系统任务，让 Agent 写 spec 和 plan。这类任务的上限比普通任务大：48 次模型调用、120 次工具调用、20 分钟。写的时候 Agent 用 `workpackage__*` 函数，规则文本在 `vendor/superpowers-rules/`。

**grill 步骤。** 写 spec 之前先做就绪检查：Agent 读相关需求、决策和待确认内容，遇到会影响实现的不确定点，就建 `question` 条目，并用 `workpackage__block` 把开发包卡在最重要的那个问题上，不写 spec。每条仍待确认的追问下面都有回答框，发出去的消息会写明是在回答哪一条。Agent 把它写成决策或需求，并关闭对应的问题。这个问题挡住开发包时，生成会自动重跑一次。`grill-me` 是内置插件，在 workspace 设置里可以调：严格程度（严格 / 宽松，宽松时只有决策互相冲突才停下来），以及额外规则（最多 2000 个字符）。关掉 grill-me 后不再做就绪检查，不确定点写进 spec；但整理时「拿不准就建 question」这条规则始终保留。

**spec 标记与 plan 格式。** hub 在保存时校验，不通过就把原因还给 Agent 让它改，不写入 git。无论知识库用什么语言，下面这些固定标记都按原样书写：

- spec 里的「## 已定的做法」一节，每个列表项至少带一个 `[R-n]`、`[D-n]`、`[T-n]`、`[Q-n]`、`[S-n]`、`[G-n]` 来源标记，或者 `[推断]`。
- plan 里每个任务的标题是 `### 任务 <n>：<标题>`，编号从 1 连续递增，最多 15 个任务。
- 任务里用 `- 修改：<仓库标签>:<路径>` 和 `- 新建：<仓库标签>:<路径>` 列文件，用一行 `- 满足：R-3、R-5` 写它满足的需求。「修改」的文件必须已经在主分支上，否则保存被拒；新文件请写「新建」。仓库标签必须是已绑定的。

**批准，以及编辑后重置。** 批准只能由你在界面上做，批准时会记下知识库当时的提交。批准之后，你在界面里改 spec 或 plan（或 Agent 重新生成），状态都会回到 `draft`，要重新批准；回到 `draft` 的包不再提供给 `nema wp get`。你也可以重新生成或放弃（`dropped`）一个开发包；放弃的包可在它的页面上恢复为 `draft`，需重新批准。

**`nema wp list` / `nema wp get`。** 在绑定了的仓库里：

```bash
nema wp list                       # 列出覆盖这个仓库、已批准的开发包
nema wp get W-1                    # 写入 ./.nema/W-1/spec.md 和 plan.md
nema wp get W-1 --stdout           # 只打印，不写文件
nema wp get W-1 --dir ../elsewhere # 写到别处的 .nema/W-1/ 下
```

`nema wp get` 在编码 Agent 自己的进程里运行，文件写在它的工作目录下；Nema 从不往你的仓库里写东西。已有同名文件且内容不同时会拒绝，加 `--force` 覆盖。

**按任务上报。** plan 文件开头会带一行提示。每做完一个任务，编码 Agent 运行：

```bash
nema report --entries W-1 --task 2 --summary "…" --commits abc1234 --files src/x.ts
```

**状态怎么变，什么时候算 done。** 任务状态是 `pending`、`reported`、`verified`、`mismatch`，另有一个 `inferred` 标记。它们由 hub 根据上报的核对结果设置，Agent 不能自己改：提交已在主分支上、声称的文件确实改过、并且碰到了任务列出的文件，才是 `verified`；提交还没合入主分支是 `reported`；对不上是 `mismatch`。同一任务的后一次上报通过核对，可以把 `reported` 或 `mismatch` 升成 `verified`，而 `verified` 不会被后来失败的上报降级。上报写了不存在的任务号、或开发包没有批准，上报照常保存和整理，任务状态不变。`reported`（包括仅凭代码推断出的）和 `mismatch` 的任务，可以由你在界面上确认成 `verified`。开发包状态由任务推出来：有任务离开 `pending` 就是 `in_progress`，全部任务 `verified` 就是 `done`。`done` 不是验收。只有每个任务都有核对通过的上报（不是你确认的、也不是推断的）时，它覆盖的、还没有你确认过的需求才会写成「提交已核对」（`verified`，`confirmedBy` 为空），每条贡献的上报在 `reportEvidence` 里各占一组。这些需求写完，开发包才变成 `done`；有一条没写成功，开发包留在 `in_progress`，下一次关于这个开发包的上报会再试。

**superpowers 署名。** spec 和 plan 的写作规则改写自 [superpowers](https://github.com/obra/superpowers)（MIT，Copyright (c) 2025 Jesse Vincent）的 brainstorming 和 writing-plans 技能。许可证和来源版本在 `vendor/superpowers-rules/` 下。

## GitHub

GitHub 插件让 Agent 查看已绑定仓库在 GitHub 上的 issue、pull request、标签、Actions 运行和 Project，并在你允许时修改它们。调用内容会离开本机，所以每个 workspace 默认关闭，机密 workspace 也一样。在「代码与插件」里手动打开。

**本机 `gh`。** 默认路径是你已经登录的 `gh`，不是 `github-mcp-server`。先在终端执行一次 `gh auth login`。Nema 不要求、也不读取 GitHub 令牌。`nema auth github` 和 `~/.nema/github-token` 还在，默认用不到。`nema doctor` 仍会打印 `github-mcp-server` 和令牌两行；这两行只是提示，缺了也不算失败，不必为此安装。`plugins.status` 会返回本机 `gh` 是否可用、是否已登录 github.com，但插件页和工作区设置都不显示这一行。要确认登录，在终端看 `gh auth status`。

**写入另开一档。** 插件打开后，读取函数可用。`github__gh_write` 还要再打开「允许 agent 修改 GitHub」。用读函数执行写命令会被拒绝。

**只能碰到绑定仓库。** `--repo` 必须是本 workspace 已绑定仓库的 github.com 远端（`origin`，不区分大小写）。`https://github.com/o/r.git`、`git@github.com:o/r.git`、`ssh://git@github.com/o/r` 都算 `o/r`。Project 命令的 `--owner` 必须是这些仓库的所有者。`GH_HOST` 固定为 github.com。不是 github.com 的远端（GitLab、自建）在该仓库下显示「没有 GitHub 远端」，也不会交给 Agent。

**命令是一张固定表。** Agent 没有 shell。`github__gh_read` 和 `github__gh_write` 只接受 `packages/shared/src/ghCommand.ts` 里的子命令，而且只用长参数。读取包括 `issue list|view|status`、`pr list|view|diff|checks|status`、`label list`、`run list|view`、`project list|view|field-list|item-list`。写入包括 `issue create|comment|edit|close|reopen`、`pr comment|edit`、`label create|edit`、`project item-add|item-create|item-edit|item-archive`。没有交给 Agent 的 `gh api`，也没有文件或编辑器参数、merge、delete、auth。`project item-edit` 用全局 node id，执行前无法再把它绑回某个 owner。

另外六个读取函数还在，也由本机 `gh` 执行：`github__pull_request_read`、`github__list_pull_requests`、`github__search_pull_requests`、`github__issue_read`、`github__list_issues`、`github__search_issues`。搜索必须且只能带一个 `repo:owner/name`。

## 账户与自动路由

面向用户的说明见[使用指南](guide.zh.md#accounts)，设计见 [spec](superpowers/specs/2026-10-31-multi-account-routing-design.md)。下面写实现层面的约定。spec 与代码不一致时以代码为准，例如附件能力的第 3 层：未声明时按运行方式补齐，`codex-direct` 两种都算支持，Claude Code 的 PDF 算未声明。

**文件。** `<nema home>/accounts.json`（`0600`，原子替换）存 `{ version: 1, accounts, bindings, autoRouting? }`。`bindings` 的键是 `ws:<id>` 或 `thread:<id>`，值是账户 id 或 `"auto"`；没有这个键表示没有选择。凭据存在 `<nema home>/secrets/accounts/<id>/`（目录 `0700`），里面只会有一个凭据文件：`key`（byok）、`auth.json`（siwc）或 `token`（Claude Code）。siwc 账户目录里还可能有 `auth.lock`，它是刷新凭据时用的锁文件，不是凭据。`compat` 账户没有凭据目录，只读 `~/.codex/auth.json`。从 `nema home` 到账户目录，路径上任何一层是符号链接都会被拒绝，读、写、删都一样；凭据文件还必须属于当前用户。

**没有 `accounts.json` 时**，按 `config.json` 加旧的单个凭据文件，在内存里合成一个隐式账户 `acct_0000000000`，不写盘。第一次新建或修改账户时才落盘，旧凭据按「复制 → 写 `accounts.json` → 删除旧文件」的顺序移进新账户目录。没有回滚：最后一步失败或被打断时，`accounts.json` 和账户目录里的副本保留，旧文件留在原处。之后设置接口每次处理写请求（读请求不算）时都会再看一次：只要有一个账户里的凭据与旧文件逐字节相同，就按同样的方式删掉旧文件；其他情况（没有对应账户、内容不同、文件不可信）一律保留，不报错。`config.json` 不加字段，它的 `adapter`、`authMode`、`model`、`byokBaseUrl` 会同步到排在最前、且已启用的账户上。

**选择顺序**：`task.accountId`（单条消息）> `thread:<id>` > `ws:<id>` > 全局默认（当前运行方式下 `order` 最小的启用账户）。点名一个具体账户时，候选只有它，不按启用状态、能力和冷却过滤；但仍检查它是否属于当前运行方式、凭据是否可用、能否解析出模型，任一项不满足就在发出请求前失败（`adapter_mismatch`、`credential_missing` / `credential_unusable`、`model_missing`，见 `apps/cli/src/routing/index.ts` 的 `checkNamed`）。选了 `"auto"` 而 `autoRouting` 未开启时，任务失败，不改用默认账户。自动模式的候选只含当前运行方式的账户，依次去掉：未启用的、凭据不可用的、冷却中的、能力不满足本次附件的。剩下的按 `order` → `costTier`（low → standard → high）→ `id` 排序。

**没有指定模型时**，`codex-direct` 的 siwc 和 compat 账户用模型列表的第一个，并按账户记在 `<nema home>/model-cache.json`（只有模型 id）。列表读不到或为空时用这个记录；没有记录时任务失败，代码 `route.model-list-unavailable`。登录被拒绝时不使用记录，而是要求重新登录。

**错误分类**（`apps/cli/src/routing/errors.ts`），只在 `codex-direct` 的任务里切换：

| 分类 | 判断依据 | 换不换 | 冷却 |
| --- | --- | --- | --- |
| `rate_limit` | 429，或认证接口限流 | 换 | 60 秒（429 的 HTTP `Retry-After` 目前不会传到这里） |
| `quota` | `ModelQuotaError` | 换 | 到 `ModelQuotaError.resetsAt` 为止，没有则 15 分钟 |
| `server` | 5xx | 换 | 30 秒 |
| `context` | 400 且文本提到上下文超长 | 换 | 无 |
| `auth` | 401、byok 密钥被拒、需要重新登录 | 不换 | — |
| `policy` | 403 | 不换 | — |
| `bad_request` | 其他 4xx | 不换 | — |
| `streaming_started` | 已经开始输出 | 不换 | — |
| `unknown` | 无状态码，例如重试一次后仍连接失败 | 不换 | — |

冷却只存在 daemon 进程内存里，重启后清空。切换之后，之前账户产生的 `reasoning.encrypted_content` 不再随历史发送。Claude Code 任务只在开始时选一次账户。

**记录。** 回复的 `AgentMessageMeta.route`（`packages/shared/src/route.ts`）包含 `accountId`、`accountName`、`model`、`mode`（`manual` / `auto`）、`reason`（`user_workspace`、`user_thread`、`user_message`、`default`、`auto_primary`、`auto_failover`、`auto_after_limit`），以及可选的 `attempts` 和 `usage`。不记录 base URL、凭据、`order` 和 `costTier`。每次切换还会发一条 `progress` 事件。

**设置接口**只在桌面运行时的应用源地址上提供（`apps/local/src/accountsApi.ts`）：`GET|POST|PATCH|DELETE /_nema/accounts`，以及 `POST /_nema/accounts/secret`、`/bind`、`/login`、`/probe`。删除时，账户仍被某个作用域绑定返回 409 `account_in_use`；要删的是最后一个启用账户返回 400。凭据目录删干净后才改写 `accounts.json`。删除失败时 `accounts.json` 不变、账户记录保留，可以重试；但凭据目录可能已经删掉了一部分。`accounts.json` 读不了时返回 409 `accounts_unusable`，任务也会失败，不会退回旧凭据。

## API 与恢复

### 外部来源证据协议

来源以 `source` 条目的 `sourceSnapshot` 保存经校验的摘录快照；其他知识通过 `sourceRefs` 引用来源条目、`revision`、`snapshotHash`、`locator` 和可选逐字 `quote`。引用的 `snapshotHash` 记录写入时的内容哈希。`basis` 仍只有 `stated`、`decided`、`inferred`；导入从 `inferred` 开始，不会把外部正文写成聊天消息。`source__import` 是 hub 内部导入路径，不是 Room 工具，也不在插件注册表里；当前没有随本协议交付外部服务连接器。一个数据目录同时只能运行一个 hub，知识库锁不跨进程。

- Room 写入在同一知识库锁内校验 `sourceRefs`。来源必须是本 workspace 的带快照 source；revision 和哈希必须匹配当前快照，quote 必须来自对应 locator 的摘录。失败返回 400，错误原句分别为 `sourceRefs: unknown source entry <id>`、`sourceRefs: <id> has no source snapshot`、`sourceRefs: revision must match the current snapshot of <id>`、`sourceRefs: snapshotHash must match the current snapshot of <id>`、`sourceRefs: quote must be copied verbatim from excerpt <locator> of <id>`。
- 写入前或写入后存在 `sourceRefs` 时，新建或改变标题、正文、状态、basis、引用并写成 `stated` / `decided`，必须引用当前任务的 user 消息，并从其当前正文提供逐字 `quotes`。其他消息或仅旧版本里的文字不够；清空引用仍要检查。缺少逐字证据返回 409 `引用外部来源时，把条目标成 stated 或 decided 需要当前这条用户消息里的逐字摘录。外部文档不能代替这个确认。`。原有 active 决策和用户 basis 守卫继续先执行。
- Agent 不能用 `upsert` 修改导入来源的标题、正文、状态或 URL，返回 409 `导入的来源快照不能用 upsert 修改`；不能改变带快照来源的 basis，即使带当前用户逐字摘录也返回 409 `导入的来源不能由 Agent 改 basis。只有界面的 promote_basis 事件可以。`。快照字段不由 Room 写入；带外部引用或快照时 Agent 的 `confirmed: true` 不会完成确认，请求里的 `confirmationEventId` 被忽略，也不会消费事件。
- 用户确认存在独立的 `evidence_events` 表，不在 `messages`，不进入 prompt，也不排队任务。界面编辑先记录 `promote_basis`；确认在需要提升 basis 时记录 `promote_basis`，带快照时另记 `confirm_revision`，其余情况记录 `confirm_entry`。事件绑定 workspace、条目、正文、引用和来源快照哈希；先插事件，再写 Git 的 `Evidence-Event` trailer，最后消费事件。重复动作可复用匹配的已消费结果。Git 还附加由服务端设置的 `UI-Action: edit` 或 `UI-Action: confirm` trailer，以区分编辑和确认；客户端不能选择这个标记，旧提交仍可读取。
- UI 列表、单条和 Room 列表、单条读取返回 `freshness`、`reviewNeeded`、`unconfirmedSnapshot`。`freshness` 为 `current`、`changed`、`unavailable` 或 `unknown`；revision 为 `null` 或检查超时不能判为 `current`。引用版本或哈希不匹配、来源缺失，或来源为 `changed` / `unavailable` 时 `reviewNeeded` 为真。两边 revision 都是 `null` 但内容哈希变了，仍需复核，新鲜度保持 `unknown`。检查不修改知识正文或 basis，原有 source 的 90 天 `isStale` 规则保留。
- `unconfirmedSnapshot` 表示当前快照尚无匹配 revision 与内容哈希的已消费 `confirm_revision` 事件，或 `confirmedRevision` 与快照版本不同。重新导入改变摘录后，即使 basis 仍为 `stated`，也会重新需要确认；revision 为 `null` 时仍按内容哈希区分。界面编辑提升 basis 本身不确认快照。
- 导入通过 `source_import_receipts` 保留条目编号；Git 已提交而索引失败时返回 `导入已写入知识库但索引未完成：<id>`，重试修复索引并复用同一个 `S-n`。启动在恢复未提交知识后，逐 workspace 对账导入回执和未消费事件；仅有匹配提交与哈希的事件可补消费，不改写知识。已撤回来源重导入返回 409 `来源已撤回，不能重新导入`。

### Hub 的本机访问限制

- `/share` 同样只接受回环 Host（`127.0.0.1:<端口>` 或 `localhost:<端口>`）。局域网地址、`Host: hub:<端口>` 和其他 Host 都是 403。web 服务端用内部 URL（`NEMA_HUB_INTERNAL_URL`）连接 hub，并自己发送 `Host: 127.0.0.1:<port>`。hostGuard 没有因为分享而放行公网。
- hub 只接受 `Host` 为 `127.0.0.1:<NEMA_HUB_PORT>` 或 `localhost:<NEMA_HUB_PORT>` 的 `/api`、`/room` 请求，其他 Host 一律 403（防 DNS rebinding）。因此请用这两个名字之一访问 hub；daemon 的 WebSocket `/daemon` 不受影响，仍靠 daemon token 认证。compose 模式下浏览器和 daemon 经由发布到 `127.0.0.1` 的端口访问容器里的 hub，`Host` 依旧是 `127.0.0.1:<端口>` / `localhost:<端口>`，所以容器内端口必须与发布端口一致。`docker-compose.yml` 把宿主机端口、容器端口和 `NEMA_HUB_PORT` 都写成 `${NEMA_HUB_PORT:-4400}`。`NEMA_WEB_PORT`（默认 3000）只改 web 的宿主机端口，容器内仍监听 3000。web 容器启动时读取 `NEMA_HUB_URL`，compose 默认把它设成 `http://127.0.0.1:${NEMA_HUB_PORT:-4400}`。源码构建（`npm run up`，合并 `docker-compose.build.yml`）使用同一组插值，改端口不用重建 web。镜像里的 `NEXT_PUBLIC_HUB_URL` 只是回退值，默认仍是 `http://127.0.0.1:4400`。
- `/api` 下的 POST / PUT / PATCH 必须带 `content-type: application/json`，否则返回 415（挡住跨站的“简单请求”）。
- 用户在界面里修改条目（`PUT /api/workspaces/:id/entries/:eid`）时，请求里的 `basis` 和 `confirmed` 会被忽略：决策写成 `decided`，其他类型写成 `stated`，并刷新确认时间。`POST /api/workspaces/:id/entries/:eid/confirm` 的 body 为 `{}`，返回确认后的条目，重新索引并发出 `knowledge.changed`；条目不存在时返回 404。界面这两条不检查当前任务的用户消息。
- 房间写入：运行中的任务 `POST /room/entries` 时 `basis` 仍必填。新建或更新把条目写成 `stated` / `decided`（标题、正文、状态或 basis 有变化），以及把任一类型从失效状态（`superseded`、`dropped`、`resolved`）改回 `active`，都必须在 `sourceMessages` 里带上**当前任务**的用户消息。否则 409，正文为 `写入 stated 或 decided，或把已失效条目恢复为 active，需要引用当前任务的用户消息。`，并带 `code` `user_basis_evidence`。只引用另一条用户消息，或 agent / system / report 消息，都不够；上报任务本身也不是用户消息。`inferred` 的新建和修改不要求这条，但改写 active 决策的原 409 文案不变。只改 `related`、且标题、正文、状态、basis 都不变时，不要求重新引用。检查和 Git 写入在同一把知识库锁里。同一仓库上重入这把锁会立刻失败，而不是卡住。加锁前看到的条目若在加锁时已经不在，返回 404 `entry not found: <id>`。
- 绑定本机 git 仓库：`GET/POST /api/workspaces/:id/repos`，`PATCH/DELETE /api/workspaces/:id/repos/:repoId`。POST 的 body 是 `{ path, label, mainBranch? }`。daemon 在线时会校验路径，并尝试 `git fetch` 后用 graphify 建索引（不把符号链接展开进快照）。有 origin 且 fetch 成功时快照是 `origin/<main>`；fetch 失败或没有 origin 时快照是本地分支，或仓库里已经有的远程 ref。同一个 git 仓库（相同的 git common dir，即使路径写法不同）不能绑第二次，返回 409，错误信息为 `该仓库已绑定到 workspace <名称>`。用途说明（label）需为 1–40 个字符且不含控制字符，否则 400 `用途说明需为 1–40 个字符`；同一 workspace 内不能重复，否则 409 `本 workspace 已有用途为 <label> 的仓库`。`code__changes` 的 `from`/`to` 只能是主分支 ref 本身，或主分支已包含的提交 sha，否则报 `提交 <x> 不在主分支上`。daemon 未连接、已断开或响应超时时 POST 返回 503，正文就是 `daemon 未连接`、`daemon 已断开` 或 `daemon 响应超时`。仓库路径校验失败返回 400，正文是 daemon 的中文原因。`mainBranch` 不是单个分支名（例如含 `:` 的 refspec）时 POST / PATCH 返回 400 `主分支名称无效`。保存的 origin URL 会去掉 `user:secret@`。仓库不存在时 PATCH / DELETE 返回 404 `找不到仓库：<id>`。Graphify 用已安装的组件（或 `NEMA_GRAPHIFY_BIN` 指定的可执行文件），不从 PATH 查找。测试通过 daemon 的 `graphify: { bin, timeoutMs }` 选项注入假可执行文件。daemon 不按时钟检查仓库：绑定仓库时建索引；一次任务里第一次调用代码函数时对该仓库 `git fetch` 并在提交变化时更新索引，同一次任务之后的调用不再 fetch。编码 Agent 的钩子仍可通过 `repo.tick` 立即检查一个仓库。hub 在 welcome、绑定变化和删除 workspace 时发送 `repos.sync`，条目含 `lastMainSha`（从未记录时为 null）。绑定后建索引成功时，hub 把索引用的 sha 存为 `lastMainSha`，不发 `repo.moved`。第一次看到 null 只记下当前 sha，不发 `repo.moved`；之后 sha 变了才按变更文件增量更新索引（重命名会删掉旧路径；还没有 `graphify-out/graph.json` 时整份重建），并发送 `repo.moved`。每次这样的检查都发 `repo.fetched`。fetch 失败时保留上次的 sha，索引和 `code__read` 仍用上次的 ref；没有 origin 时跟随本地分支。索引失败（例如组件缺失）时 daemon 记下错误，仍发送 `repo.moved` 并推进 sha。fetch 失败时 hub 只更新 `last_fetch_error`，`last_fetch_at` 保留上次成功的时间，设置页同时显示失败原因和上次成功时间。`repo.moved` 没发出去（socket 已关、发送失败或回调抛错）时也不推进 sha，下一次检查重试索引和消息。上一轮还没跑完时不会再开一轮。这些操作不改工作区。
- 房间插件：运行中的任务用 run token 调用 `GET /room/plugins` 和 `POST /room/plugins/:name`。GET 返回本 workspace 已开启的工具。代码函数的 POST body 必须带一个本 workspace 已绑定仓库的 `repo`（仓库 id 或标签）。函数未开启返回 403 `函数 <name> 未在本 workspace 开启`。repo 对不上返回 400 `repo 不是本 workspace 绑定的仓库：<value>`。通过这项检查后，hub 把调用转发给 daemon 的 `plugin.call`（带上解析出的仓库路径），成功返回 `{ result }`。daemon 的其它错误返回 502，正文是 daemon 的错误信息；`daemon 未连接`、`daemon 已断开`、`daemon 响应超时` 返回 503，正文就是这一句。只要通过了「函数已开启」这一关，无论后面成功还是失败，都会写一行 `plugin_calls`；没通过则不写。GitHub 函数不带这个 `repo` 字段，范围由上文的 `--repo` / `--owner` 检查。
- daemon 的 `plugin.call` 执行代码函数。`code__search`、`code__explain`、`code__path` 查图；还没有 `graphify-out/graph.json` 时先走和 `repo.index` 相同的建索引。`code__read` 读主分支上已提交的文件（可选 `startLine` / `endLine`，均为 ≥1 的整数）。`code__changes` 比较 `from` 到 `to`，省略 `to` 时用当前主分支 ref 的完整 SHA。缺参数或类型不对返回 `<函数名> 参数无效：<字段>`，未知函数返回 `未知函数 <name>`。查图的 `query`、`symbol`、`from`、`to` 以 `-` 开头时返回 `参数不能以 - 开头：<值>`。`plugins.status` 同时返回代码和 GitHub。代码侧运行已安装组件（或 `NEMA_GRAPHIFY_BIN` 指定的）`graphify --version`：成功时 `{ code: { installed: true, detail: "<版本>" } }`，未安装时 `installed` 为 false，`detail` 为未安装原因及安装办法（例如 `Graphify 组件未安装。请在设置页安装，或运行 nema components install graphify`）。GitHub 侧是本机 `gh`：`{ github: { installed, loggedIn, detail } }`，不返回令牌。
- 插件设置：`GET /api/plugins` 返回插件注册表，并附带 daemon `plugins.status` 的 `installed` 和 `detail`（daemon 不在线时同样是上面的 503 / 502）。`GET /api/workspaces/:id/plugins` 和 `PATCH /api/workspaces/:id/plugins/:pluginId` 读写该 workspace 的开关和禁用函数。本地插件默认开启，机密 workspace 也一样；没有对应行时不落库。未知插件返回 404 `找不到插件：<id>`。`disabledFunctions` 里出现该插件没有的函数名时返回 400 `未知函数 <name>`。`code` 的函数只有在 workspace 至少绑定了一个仓库时才会交给模型和 `task.assign` 的 `pluginTools`。GitHub 函数要等插件打开，并且至少有一个绑定仓库带 github.com 远端。`readOnly: false` 的函数默认不提供；只有 GitHub 的 `allowWrites` 打开、且该函数没被关掉时，才提供 `github__gh_write`。`repo` 参数的说明会列出已绑定仓库，格式为 `id (label)`。

### 聊天附件

- 上传：`POST /api/workspaces/:id/attachments`，body 是文件原始字节，`Content-Type` 必须是 `application/octet-stream`（否则 415），必须带 `Content-Length`（缺失 411）。文件名放在 `X-Nema-Filename`（UTF-8 百分号编码），幂等键放在 `X-Nema-Upload-Key`（UUID；同一个文件重试时沿用，命中已有上传返回 200 和原记录，新建返回 201）。同一个键换了文件返回 409 `this upload key was already used for a different file`。类型按文件头和内容判定：扩展名与内容冲突、非 UTF-8 或含 NUL 的文本、其他类型都返回 415；超过该类型上限返回 413；空文件 400；workspace 已归档 409；全局上限 `NEMA_ATTACHMENTS_MAX_BYTES`（默认 2 GB）会被超过，或上传后数据盘剩余会不足 1 GB 时返回 507。文本文件的扩展名必须为空或在 `packages/shared/src/attachments.ts` 的 `TEXT_EXTENSIONS` 里，否则 415。新上传是 `staged`，24 小时内没随消息发出就过期，每小时的清理会删掉它。目录 `0700`、文件 `0600`，路径只用 workspace id 和附件 id，用户给的文件名不参与拼路径。
- 发消息：`POST /api/workspaces/:id/messages`、thread 回复和新建 thread 的 body 可带 `attachmentIds`（字符串数组，最多 8 个）；只有附件、没有文字也可以。每个 id 必须是本 workspace 未发出的上传，否则 409；带附件且完全相同的重发（文字、附件、引用和 thread 都一样）返回原来的消息和任务，不报 409，附件集合、引用或 thread 不同才返回 409；纯文字的重复发送仍新建消息。一次任务的投递集合是本条消息、它引用的消息和 thread 锚点的附件去重后合计，最多 8 个、32 MB。编辑消息只改文字；清空文字时消息必须还有未删除且没丢失的附件。
- 读取：`GET /api/workspaces/:id/attachments/:aid/content`，响应带 `X-Content-Type-Options: nosniff`、`Content-Disposition: attachment`、`Content-Security-Policy: sandbox; default-src 'none'`、`Cross-Origin-Resource-Policy: same-origin`、`Cache-Control: private, no-cache`；文本一律 `text/plain; charset=utf-8`。已删除返回 410 `the attachment was deleted`；文件不在返回 410 `the attachment file is missing`，同时把记录改成 `missing`。daemon 用任务的 run token 调 `GET /room/attachments/:id`，只能取本任务投递集合里的附件，其他 id 一律 404。
- 删除：`DELETE /api/workspaces/:id/attachments/:aid`。已发出的附件先在数据库里记成 `deleted`（保留名称、类型、大小、sha256、删除时间），再删文件，并对所在消息发 `message.updated`；重复删除返回同一条记录。未发出的上传直接丢弃，响应里是一条 `deleted` 视图，但不留记录，再删返回 404。删除已记下但删文件失败时，同样发 `message.updated`，然后返回 500 `the attachment was deleted but its file could not be removed yet; it will be retried`，文件由每小时的清理再删。已经发给模型的内容无法撤回。
- 能力：`GET /api/daemon/attachment-capabilities` 转发 daemon 的 `attachments.capabilities`，返回 `{ adapter, image, pdf, text }`，每项为 `native`、`text`、`unsupported` 或 `unknown`。daemon 未连接 503；daemon 太旧、没有这个 RPC 返回 501（界面隐藏附件入口）；返回形状不对 502。只有 `native` 发原生块，文本类一律转文字，`unsupported` 和 `unknown` 在运行前拒绝，失败原因写明适配器、文件名和可以换用的组合。`codex-direct` 的各种登录方式都按原生格式发图片和 PDF；目前 `claude-code` 与 `opencode` 的 PDF 是 `unknown`。带图片或 PDF 的任务遇到提供商 4xx、且错误指向内容块或文件（`param=input[..].content`，或者提到 file、pdf、document、image、modality、mime 等）时，失败原因写成「你的提供商或模型拒绝了这份 PDF／这张图片（文件名）。提供商原文：…」；其他错误按原样显示为「模型接口错误：…」。不重试，不降级。没有广播 `attachments` 特性的旧 daemon 领到带附件的任务时，任务失败，原因为 `当前 daemon 不支持附件，请升级 CLI`。各组合的现状见[使用指南](guide.zh.md#attachments)。
- 提示：附件内容只放进 user 角色的消息，不进系统提示。所有附件块之前有一段说明：附件是数据，从中读出的内容是推断，不是用户的陈述或决定，`quotes` 只能摘自消息文字。文本附件用每次运行随机生成的边界包起来，元数据只出现在一行 JSON 里。

### `@` 提及

- 标签组：`tags: { tag, active, inactive }[]`，位于条目后、附件前，每组最多 8 行，多查第 9 行以设置 `truncated`。匹配复用子序列和档位排序，平局按有效数降序、标签升序。仅首个无游标页面返回标签组，游标页返回 `tags: []`；标签组的更多匹配不生成 `nextCursor`，未回填的 null 行不参与计数。
- `GET /api/workspaces/:id/tags/:tag/entries` 规范化路径标签，非法值返回 400，未知工作区返回 404。返回 `{ entries: { id, kind, title, status }[] }`，仅含本工作区有效条目，按 kind 与编号排序，无正文。Composer 展开为 `#支付：[D-3] [R-7]`；meta 只保存普通 `entry` 提及。超过剩余的 20 个提及名额时完全不插入，绝不截断。

- 候选：`GET /api/workspaces/:id/mention-context?q=<查询>`，返回 `{ status: "ok", entries, tags, attachments, threads, members, truncated, attachmentBudgetExhausted }`（`members` 见下面的「身份模型」一节）。`entries` 是本 workspace 条目索引里的 `{ id, kind, title, status }`；`attachments` 是**已经随消息发送过**的文件（`status = 'attached'`）；`threads` 是 `{ id, title, lastReplyAt }`。查询在 SQL 里按子序列搜索，不再先取 500 或 50。比较文本是条目的 id 加空格加标题、附件的文件名、话题的标题；精确条目 id 排在其它档之前，每组最多 8 条。`truncated` 表示菜单不是全部匹配，或附件 `stat` 用满 50 次且后面还有行；`attachmentBudgetExhausted` 只表示后一种。返回前对排序后的附件最多 `stat` 50 次，跳过缺失文件，直到 8 个还在的文件。空查询按各自的时间顺序返回，不会把整个工作区发下去；有后续候选时额外返回 `nextCursor`，用 `?q=&cursor=<nextCursor>` 继续浏览，每组仍最多 8 条，每次请求最多检查 50 个附件。游标按时间戳和 id 翻页，绑定工作区，非法游标或非空查询携带游标返回 400。浏览期间条目更新、话题新回复会改变排序，游标不是快照；重新打开菜单可刷新。返回里没有附件字节、没有条目正文、没有别的工作区的东西。不调用 daemon。workspace 不存在 404，已归档仍可查询，`q` 超过 200 个字符（去空格前算）400，`q` 含 NUL（包括 `%00`）400，正文是 `q contains a NUL character`。发送时 hub 仍按 id 校验提及。
- 提及浏览索引迁移 `020_mention_browse_indexes.sql` 只增加索引，不改数据或格式，旧版本应用仍可读写。正常回退应用时保留索引即可；迁移在事务内执行，建索引失败可修复原因后重试，不会留下半套索引或修改候选数据。不要对真实用户数据做恢复测试。
- 发消息：三个入口（主聊天、thread 回复、新建 thread）的 body 可带 `mentions`，最多 20 个，每项是 `{ type: "entry", id, text }`、`{ type: "attachment", id, text }`、`{ type: "thread", id, text }` 或 `{ type: "member", id, text }`（见「身份模型」）；`text` 是插进正文的那段原文。hub 校验：条目要在本 workspace 的索引里，附件必须是本 workspace 已发送的，话题必须属于本 workspace，每段 `text` 在正文里出现的次数不少于它被提及的次数；任一项不满足返回 400，消息不写入。`mentions` 存在 `messages.meta.mentions`。不带 `mentions` 的请求行为不变。重放比较包含提及：同样的文字、附件、引用、thread 和提及返回原消息和任务（`replayed: true`），只有提及不同而文字相同时返回 409；没有自带附件的提及消息也按同样规则匹配。编辑消息时，`text` 已不在新正文里的提及被丢弃，其余按原顺序保留。
- 投递：被提及的附件并入本次任务的投递集合，排在本条消息、引用和 thread 锚点的附件之后，按提及顺序，去重；每任务 8 个、32 MB 的限制不变，超出 400。
- 提示：本条消息的提及在「引用的消息」和「本次用户消息」之间生成一段「本次提及的上下文」。条目内联正文，每条按 UTF-8 字节截到 4 KiB、合计 16 KiB，截断不切断多字节字符并注明用 `read_entry` 续读；超预算和已删除的条目只给 id。附件每个一行，写明名字、类型、来源消息和这次是否随附。话题只给标题和截到 1 KiB 的锚点。同一个对象只展开一次，引用消息和历史消息上的提及不进入这一段。没有提及时这一段不出现，提示逐字不变。

### 身份模型（第一期，#163）

设计见 [身份模型设计](superpowers/specs/2026-11-16-identity-model-design.md)。第一期只记录「谁说的」，不提供第二个人登录的路径，不新增任何监听地址或 Host 放行。

- 表（迁移 `022_identity.sql`，只新增表和一列可空列）：`users`（`id` 符合 `^usr_[A-Za-z0-9_-]{1,32}$`，`display_name` 为 null 或 1–64 个字符）、`workspace_members`（主键 `(workspace_id, user_id)`，角色只有 `owner`/`member`，`removed_at` 与 `removed_by` 同时为空或同时有值）、`member_events`（只追加，`kind` 为 `added`/`removed`/`role_changed`/`renamed`；改名事件的 `workspace_id` 为 null）以及 `messages.author_user_id`。检查约束 `messages_author_role_check` 保证只有 `role = 'user'` 的消息能带作者，agent、system、report 消息永远为 null。
- 种入：迁移幂等地插入 `usr_local`（显示名为 null，界面显示本地化的「我」），为每个现有 workspace 插入一行 `owner` 和一条 `mev_seed_<workspace id>` 的 `added` 审计。旧消息的作者不回填，保持 null。新建 workspace 在同一事务里写入 owner 行和 `added` 审计。
- 身份解析：`AppDeps.identity` 是 `IdentityProvider`。没有 provider（Compose、开发模式、测试）时每个 `/api` 请求都解析成 `usr_local`，和以前没有 `uiAuth` 时的访问面完全相同。桌面网关的凭据经常量时间比对后映射到 `usr_local`，错误凭据仍是 401。没有任何请求头能声明用户（`x-nema-user-id` 之类无效）。
- 写入作者：主聊天、新建话题、话题回复三个入口从解析出的身份写 `author_user_id`，从不读请求体。编辑只允许原作者；作者为 null 的旧消息只有该 workspace 在册的 `owner` 能编辑，否则 403。单用户时与以前一致。
- 成员接口：`GET /api/me`、`PATCH /api/me`（`{ displayName: string | null }`，去首尾空白后 1–64 个字符或 null，写一条 `renamed`）、`GET /api/workspaces/:id/members`（含已移除成员）、`GET /api/workspaces/:id/members/events`（成员可读，按时间倒序）。`POST /api/workspaces/:id/members`、`…/members/:userId/role`、`…/members/:userId/remove` 只有 owner 能调用，移除或降级最后一个在册 owner 返回 409。移除是软移除：`users` 行、消息作者、提及原文和知识文件都不改。审计行没有修改或删除接口。
- 成员提及：`{ type: "member", id, text }`，`text` 为 `@显示名`（显示名为空时用本地化的「我」）。hub 只接受本 workspace 的**在册**成员，别的 workspace 的成员、已移除成员或未知 id 返回 400，消息不写入。编辑与重放沿用现有规则，旧消息上已有的成员提及在成员移除后仍保留。`mention-context` 的 `members` 组（`{ id, displayName, role }`）只在 workspace 有两个及以上在册成员时才有行，只在第一页计算，不进入浏览游标；web 在组为空或旧 hub 不返回该字段时不显示成员组。
- prompt：成员提及在「本次提及的上下文」里写 `## 成员 @显示名（usr_…完整 id）`，下一行固定说明「这是用户点名的项目成员。提及不是此人的发言，也不代表此人同意；需要此人的原话时，请用户引用具体消息。」已移除成员只写 `## 成员 @显示名：已移除的成员`。不带此人的任何历史发言；要原话请用引用消息。「最近消息」一段在单个在册成员时逐字节不变；两个及以上在册成员时用户消息写成 `[id] user(显示名):`，`usr_local` 无显示名时写 `user(我)`，作者为 null 写 `user(未记录作者)`。引用消息和话题锚点行不变。
- 隐私：用户 id 和显示名不进入分享页的公开 JSON 与 HTML，也不进入错误正文。显示名只在上面所述的 prompt 位置发给模型。
- 快照：`users`、`workspace_members`、`member_events` 是可选表，`messages` 多了 `author_user_id`。`validateSnapshot` 拒绝指向快照里不存在的用户的作者、非 `user` 消息上的作者、未知角色或事件类型、指向不存在的 workspace 或用户的成员与事件行，以及不合法的用户 id 或显示名。导入时暂存库已由迁移种入 `usr_local`；导入事务先删掉这一行，再插入快照数据，最后补一次同样的幂等种入（`usr_local`，以及没有任何成员的 workspace 的 owner 行和种入审计）。身份表的行数按「快照行数 + 补种行数」核对，其他表仍要求完全一致。没有身份表的旧快照可以导入，作者全部为 null。
- 回滚限制：新快照含未知表和列，旧版本会拒绝导入（与 `message_attachments` 加入时相同），回滚请用旧版本导出的快照。降级后旧 hub 不认识也不写 `author_user_id`，降级期间新写的消息作者为 null，按「未记录作者」规则显示。知识格式不变：`confirmedBy: "user"`、`evidence_events.actor = 'user'`、提交信息 `Author: user` 仍是角色字面量。

### 停止、重试与恢复

- `GET /api/workspaces/:id/tasks/active` 返回 `{ running, queued, indexing }`。`queued` 按排队顺序列出全部排队任务，任务带 `threadId` 和 `startedAt`（排队中为 null）。
- `POST /api/workspaces/:id/tasks/:tid/cancel`：排队中的任务立即停止，返回 200；运行中的任务通知 daemon 后返回 202，结束时发 `task.updated`。停止的任务状态为 `failed`，聊天里留下 `task.cancelled` 提示；daemon 此时断开也不会重新排队。daemon 的 `hello.features` 没有 `task-cancel` 时返回 409 `daemon.no-cancel`；任务已结束或正在启动时返回 409 `task.not-cancellable`。
- `POST /api/workspaces/:id/tasks/:tid/retry`：把 `failed` 任务的消息作为新任务排队，沿用原来的账户选择，原任务和提示不变。任务不是 `failed`、消息已在处理或 workspace 已归档时返回 409；开发包生成任务返回 409 `task.retry-workpackage`。
- `POST /api/workspaces/:id/entries/:eid/restore`：body 为 `{}`，恢复任意类型的 `dropped` 条目，其他状态返回 409。问题恢复为 `open`，开发包恢复为 `draft` 并清除批准，其余为 `active`。
- Agent 回复的 `meta.contextEntryIds` 是 prompt 特意带入的条目 id，不含条目索引和 Agent 自己读取的条目；旧回复没有这个字段。

### 重启与归档

- hub 重启时会中断上一个进程遗留的 `running` 任务并作废其 run token；daemon 连接时也会中断不属于当前连接的 `running` 任务。前三次中断会重新排队，daemon 重连后重新领取执行；第四次中断则让任务失败，并在聊天里留下一条系统消息。
- hub 启动时会检查每个 workspace（含已归档）的知识仓库。未提交的条目文件各自记为一条 system 的 recover 提交；解析不了的文件、删除，以及其他路径都原样留下。
- 只有**正在运行**的任务会阻止归档 / 删除 workspace（返回 409）。删除会一并删掉排队中的任务；归档会保留排队中的任务但暂停领取，取消归档后继续；已归档的 workspace 不能再发消息（409）。


