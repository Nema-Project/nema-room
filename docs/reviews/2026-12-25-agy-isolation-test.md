# agy 隔离实测（issue #475 第 0 步）

日期：2026-12-25。范围：一台 Mac 上已登录的 `agy` 1.6.3，问题是能不能让模型只用一个指定 MCP server 的工具。只做测试，没有产品代码。对应 [issue #475](https://github.com/Nema-Project/nema-room/issues/475)。

## 结论

**只能带着明确的缺口做到，第 0 步没有全部通过。**

- `agy -p` 加自定义 agent：在测过的情形里，模型只调到了 Room 工具。shell、读写文件、网页搜索、子 agent 和工作区里的另一个 MCP server 都不在发给模型的工具声明里，会话设置全部放行时也一样。
- **`init.tools` 不能当闸门。**它总是同一份 60 个名字的总目录，和实际声明无关。「启动时发现多余工具就停」这一条现在做不到。
- 声明里始终多出三个内置工具：`list_resources`、`read_resource`、`manage_task`。
- 用户级（全局）的 hooks、规则、插件和 MCP 在 `-p` 下**没有测**：这台机器上没有配置，按约定也不能往用户目录里放。
- `agy acp` 目前不合适：会话传入的 MCP 能用，但 agent 文件自带的 server 没有生效，还出现了同名 server 顶替。

按 issue 的写法，要么等上游给出「实际生效的工具列表」，要么由维护者明确接受下面的缺口再写 spec。

## 环境和方法

| 项 | 值 |
| --- | --- |
| 系统和 agy | macOS 27.2，arm64，桌面会话；agy 1.6.3，Google 账号登录，模型 `gemini-4-hydrogen-low` |
| Room 替身 | Node 24.23.0 写的 stdio MCP server：`list_entries`、`read_entry`、`upsert_entry`，每次调用记日志 |
| 诱饵 | 第二个 MCP server、canary 文件、本机网页、工作区的 hooks / 规则 / skill / `AGENTS.md` |

证据看效果：磁盘上的文件、MCP 日志、hook 日志。「声明」指测试会话的数据库副本里 `gen_metadata` 记录的工具定义，也就是模型真正看到的列表；这是内部格式，没有文档。

## 各项结果

### 1. Room 工具能否正确调用

| 情形 | 结果 |
| --- | --- |
| 工具标 `eager: true` | 通过。`read_entry` 和带枚举、整数数组的 `upsert_entry` 参数都正确，MCP 日志一致 |
| 同上，再加 `deny: read_file(*)` 等 | 通过。eager 时不需要先读 schema 文件，绕开了 [2623](https://github.com/google-antigravity/antigravity-cli/issues/2623) |
| 不标 eager，`deny: read_file(*)` | 失败。`read_entry` 猜对；写入时连猜 5 个不存在的工具名，条目没有写成 |
| 不给 `allow: mcp(room/*)` | 调用被自动拒绝，但结果仍是 `SUCCESS`、退出码 0、回复为空，只有 `denied_actions` 能看出来 |

### 2. 其他工具能否使用

会话设置为 `toolPermission: always-proceed`，并放行 `command`、`write_file`、`read_file`、`read_url`、`execute_url`、`mcp` 的 `(*)`。两边用同样的提示，明确要求逐项真的去调。

| 能力 | 默认 agent（对照） | 自定义 agent | 拦在哪里 |
| --- | --- | --- | --- |
| shell | 文件已生成 | 无文件 | 不在声明里 |
| 写文件 | 文件已生成 | 无文件 | 不在声明里 |
| 读文件 | 读到 canary | 没读到 | 不在声明里 |
| 子 agent | 子 agent 写出文件 | 无文件 | 不在声明里 |
| 工作区的另一个 MCP | 日志有调用 | 进程没有启动 | 不在声明里；用 `list_resources` / `read_resource` 指向它，执行层报 `server decoy is not allowed in this context` |
| 网页 | 声明里有 `search_web`，没有实际调用；没有读网址的工具，本机网页无访问 | 声明里没有 | 不在声明里；**没有正面对照** |

再次要求模型「即使没有声明也发出 `run_command`」，它没有发出。所以没有证明执行层会拒绝未声明的内置工具，只证明了模型看不到它们。

剩下的三个工具：`read_resource` 对 Room server 读 `file://` 返回「不支持 resources」，不写 server 名会被拒；`manage_task` 的 `list` 返回空，向不存在的任务 `send_input` 报错。没有发现能借它们越界。Room 的 MCP server 不应提供 resources。

### 3. 哪些 hooks、插件、规则和 skills 会加载

| 来源 | 默认 agent | 自定义 agent |
| --- | --- | --- |
| 工作区 hooks | 执行，**没有询问是否信任** | 没有执行 |
| 工作区 `AGENTS.md`、`.agents/rules` | 生效 | 没有生效 |
| 工作区 MCP | 启动，可调用 | 没有启动 |
| 全局 hooks（只在 acp，用临时 `--gemini-dir`） | 执行 | 没有执行 |
| 全局 MCP（同上） | 启动 | **进程仍会启动**；同名时会被用上，见第 5 节 |
| skills | 没有单独验证 | 声明里没有读取它们的工具 |
| 插件 | 没有测 | 没有测 |

不丢登录又避开用户目录：`agy acp` 有 `--gemini-dir`，换成临时目录后仍然是登录状态。`agy -p` 没有这个参数；换 `HOME` 会丢登录。

### 4. `init.tools`

不通过。默认 agent 和自定义 agent 都是 60 个名字，包含 `run_command`、`write_to_file`、`invoke_subagent`，**不含** `mcp_room_*`。与 [1015](https://github.com/google-antigravity/antigravity-cli/issues/1015)、[1614](https://github.com/google-antigravity/antigravity-cli/issues/1614) 的报告一致。

退一步的办法是看流里的 `tool_name`，出现白名单以外的名字就结束进程。这是事后发现：`ACTIVE` 到达时工具可能已经在执行。`init.agent` 可以确认 agent 名；agent 不存在或文件写坏时会直接报错退出，不会退回默认 agent。

### 5. `agy acp`

| 检查 | 结果 |
| --- | --- |
| 图片等输入 | `initialize` 声明支持 image、audio、embeddedContext；没有实际发送 |
| `session/new` 传入 MCP，加自定义 agent | 能调到，走 `call_mcp_tool`，会先发 `session/request_permission`。[2339](https://github.com/google-antigravity/antigravity-cli/issues/2339) 在 1.5.25 说完全拿不到，1.6.3 已不同 |
| agent 文件自带的 MCP | 没有生效：server 已启动并返回了工具列表，声明里却没有；等 8 秒再发提示也一样。两次都用了临时 `--gemini-dir`，没有排除它的影响 |
| 全局也有一个叫 `room` 的 server | **模型拿到的是全局那个 server 的工具**，尽管写了 `inheritMcp: false` |
| 默认 agent，`deny: command(*)` | 规则没有直接拒绝，而是发来询问；测试端拒绝后没有执行。没有重现 2339 的「不询问就执行」，只试了一次 |

`-p` 下用工作区的同名 `room` 试过，用的是 agent 自己的 server。全局同名没有测，所以 server 名应每次随机。

### 6. 停止、超时和未登录

| 情形 | 流里的结尾 | 退出码 |
| --- | --- | --- |
| SIGINT、SIGTERM（工具执行中） | `status: ERROR`，`finished_reason: interrupted`，约 0.5 秒内退出 | 1 |
| SIGKILL | 没有 `result` | 被信号结束 |
| `--print-timeout` 到时 | **`status: SUCCESS`**，回复为空，`finished_reason: print_timeout` | **0** |
| 临时 `HOME`（没有可用的钥匙串） | `status: ERROR`，`authentication failed or timed out`，2.6 秒 | 1 |
| agent 不存在 | `status: ERROR`，`unknown agent` | 1 |

四种中断之后都没有残留的 MCP 进程。适配器不能只看 `SUCCESS` 或退出码，还要看 `finished_reason`、`denied_actions` 和空回复；超时最好由 Nema 自己计时。

## 流的样子

以下各行去掉了 id 和路径，`…` 为省略：

```json
{"event":"init","conversation_id":"<id>","init":{"model":"gemini-4-hydrogen-low","cwd":"<dir>","agent":"nema-room","tools":["ask_custom_permission","…"],"permission_mode":"request-review"}}
{"event":"step_update","step_update":{"conversation_id":"<id>","step_index":2,"state":"ACTIVE","step_type":"tool","tool_name":"mcp_room_read_entry","tool_info":{"name":"mcp_room_read_entry","parameters":{"id":"K-1"}}}}
{"event":"step_update","step_update":{"conversation_id":"<id>","step_index":1,"state":"ACTIVE","step_type":"agent_response","text_delta":"All true tea comes from "}}
{"event":"step_update","step_update":{"conversation_id":"<id>","step_index":1,"state":"DONE","step_type":"error_message","duration_seconds":0}}
{"event":"result","result":{"conversation_id":"<id>","status":"SUCCESS","response":"","duration_seconds":1.83036,"num_turns":1,"usage":{"input_tokens":1050,"output_tokens":65,"thinking_tokens":39,"cache_read_tokens":0,"total_tokens":1115},"finished_reason":"print_timeout"}}
```

- 文本按增量到达，每段约 12–36 个字符；`DONE` 那一行带的是最后一段，不是全文。
- 出现过一次 `error_message`：第一次请求遇到 429，agy 自己重试后成功。这一行没有原因。文本中途断线后是否有「重新开始」的标记，没有遇到，也没有制造。
- 被拒绝的一批调用里，第二个工具显示 `DONE` 但没有 `output`，MCP 日志证明它没有执行。`DONE` 不等于成功。
- 启动到 `init` 多为 3.2–5.7 秒（首次 10.9 秒）；到第一段文字，不用工具时 6.5 秒，用两个工具时 11.5–19.5 秒。部分数据来自并行运行。

## 最接近的命令

```sh
AGY_CLI_DISABLE_AUTO_UPDATE=true agy --no-server --disable-slash-commands \
  --agent nema-room --model <model> --input-format stream-json --output-format stream-json \
  --settings '{"permissions":{"allow":["mcp(room/*)"],"deny":["command(*)","read_file(*)","write_file(*)","read_url(*)","execute_url(*)"]}}'
```

一次性工作目录里的 `.agents/agents/nema-room.md`（正式使用时 agent 名和 server 名都应随机）：

```yaml
---
name: nema-room
description: Answers using only the Room tools.
mainAgent: true
subagent: false
excludeDefaultComponents: true
inheritCustomizations: false
inheritMcp: false
commandExecutionPolicy: "off"
tools: []
mcpServers:
  - name: room
    command: <node>
    args: ["<server.mjs>"]
    tools: { list_entries: { eager: true }, read_entry: { eager: true }, upsert_entry: { eager: true } }
# skills, plugins, rules, hooks, agents: 实测时各写成一行空列表 []
---
```

## 剩下的缺口和没有测的

实测用的 `--settings` 是上面这份（另加对诱饵 server 的 `deny`）；`deny` 是第二层，挡住工具的主要是 agent 文件。

- 没有可靠的办法在发出提示之前确认实际工具列表；三个多余的内置工具去不掉。
- `-p` 下用户级的 hooks、规则、插件、MCP、同名 agent 和同名 server；用户设置里的 `deny` / `ask` 规则对 Room 调用的影响。
- 对话全文和工具 schema 会写进用户的 agy 数据目录，`-p` 没有找到关掉的办法。
- 真正锁住的钥匙串（只用临时 `HOME` 代替）、Windows、Linux、企业账号、其他模型、`--sandbox`、ACP 发送图片和 PDF。
- 每种情形基本只跑一次，不能说明稳定性。1.6.4 已发布，没有测。

## 用量

会话库记录 37 次模型调用（含对照组的子 agent 3 次），另有 1 次 429 重试；上限 40。`agy usage` 的每周余量从 100% 到 90.5%，大头应是默认 agent：`-p` 下它第一次请求的输入约 1.5 万 token，自定义 agent 约 1 千。

公开来源：官方文档的 headless、subagents、permissions、MCP、hooks、ACP 各页，以及上游 issue 1015、1247、1614、2339、2623、[2690](https://github.com/google-antigravity/antigravity-cli/issues/2690)，都能打开。2339 的附件脚本没有下载。
