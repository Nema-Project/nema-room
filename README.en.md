<div align="center">

<img src="docs/design/brand/nema-room-preview.png" width="96" height="96" alt="Nema Room" />

<h1>Nema Room</h1>

<p><strong>Keep your project aligned, from discussion to delivery.</strong></p>

<p>
<a href="https://github.com/Nema-Project/nema-room/releases/latest"><img src="https://img.shields.io/github/v/release/Nema-Project/nema-room?style=flat-square&color=555" alt="Latest release" /></a>
<a href="https://github.com/Nema-Project/nema-room/actions/workflows/ci.yml"><img src="https://github.com/Nema-Project/nema-room/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
<a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-555?style=flat-square" alt="License: MIT" /></a>
</p>

<p>
<a href="https://github.com/Nema-Project/nema-room/releases/latest">Download</a> ·
<a href="#quick-start">Quick start</a> ·
<a href="#from-discussion-to-delivery">Workflow</a> ·
<a href="#documentation-and-feedback">Docs</a> ·
<a href="ROADMAP.md">Roadmap</a>
</p>

<p><a href="README.zh.md">简体中文</a> · <strong>English</strong> · <a href="README.ja.md">日本語</a></p>

</div>

Nema Room is a local copilot for keeping a software project aligned. Requests, constraints, and tradeoffs scatter easily, and the same requirement can be read in more than one way. Discuss them here with an agent: keep sources and Git history, separate what you said from what the agent inferred, and clarify a conflict before it becomes the plan. Hand an approved spec and plan to **Codex or Claude Code**, then bring commit reports back into the discussion.

<img src="docs/screenshots/room-en.png" width="1100" alt="A discussion about bill exports, with requirements, decisions, and an open question in the knowledge panel." />

<p align="center"><sub>A sample discussion, organized into knowledge you can inspect and correct.</sub></p>

<a id="features"></a>

## Why Nema Room

- **Navigate by tags.** Label knowledge entries, filter the panel by one tag, expand a tag in `@` into active entry mentions, and browse tags on share pages.
- **Align understanding.** Bring scattered notes into one record. When a statement conflicts with an active decision, the copilot asks in a thread and waits for you.
- **Keep the reasoning.** Requirements, decisions, tradeoffs, and open questions retain their sources. User statements and agent inferences stay distinguishable.
- **Version your knowledge.** Changes have Git history. Correct or retract an entry without erasing where it came from.
- **Ground discussions in code.** Bind local repositories, search committed main-branch snapshots, and generate diagrams with staleness indicators.
- **Hand off with intent.** Generate a work package, resolve blocking questions, and approve the spec and plan before a coding agent picks them up.
- **Bring the evidence back.** Connect commit reports to the requirements and read that Git evidence in the discussion.

**Why Nema?** The name comes from *nemawashi* (根回し), the practice of building understanding before a decision. Nema Room keeps that coordination in the open: disagreements stay visible, and decisions keep their evidence.

<sub>English, Chinese, and Japanese UI · Light and dark themes · Separate discussion threads</sub>

<details>
<summary>Look inside a requirement</summary>

See the original statement, why it was recorded, and whether it came from you or an agent inference.

<img src="docs/screenshots/entry-en.png" width="1100" alt="A requirement with its source statement and evidence type." />

</details>

## Quick start

<a id="desktop-app-preview"></a>

### Desktop

| Platform | From the [latest release](https://github.com/Nema-Project/nema-room/releases/latest) |
| --- | --- |
| Windows x64 | `.exe` installer, or `.zip` portable app (unzip, run `Nema.exe`). Pick one |
| macOS · Apple Silicon | `.dmg` |
| Linux / Intel Mac | Use [Web / Compose](#web--compose) |

1. Install [Git 2.31 or later](https://git-scm.com/downloads), then install and open Nema Room. The window opens immediately and shows a startup screen, including the current startup phase, while the local core starts. The next launch opens the last workspace. Node and the database are bundled; Docker is not required.
2. Open **App settings → Model** and connect a ChatGPT subscription, a Claude subscription, a Responses API-compatible API key, or OpenCode (signed in with its own CLI). More accounts can be added at the bottom of the same page; see [several accounts and automatic routing](docs/guide.en.md#accounts).
3. Create a workspace and start a discussion. Bind a local repository when you want code context.

> **Preview release.** Windows builds are unsigned; macOS builds are ad-hoc signed and not notarized. Verify downloads against the release checksums. If macOS refuses to open the app, copy it to Applications and remove the download quarantine — `xattr -dr com.apple.quarantine "/Applications/Nema Room.app"` — or allow it under System Settings → Privacy & Security → Open Anyway. The app links to newer releases but never installs them. Back up `~/.nema/desktop` before upgrading. See the [desktop guide](docs/guide.en.md#desktop) for first launch, the portable ZIP, and limitations.

<a id="first-release-scope-and-requirements"></a>

### Web / Compose

PostgreSQL, the hub, and web run in containers; the daemon runs on your host. You need **Node.js ≥ 24**, **Git**, **Docker**, and **Docker Compose v2** on Windows, macOS, or Linux.

```sh
git clone https://github.com/Nema-Project/nema-room.git
cd nema-room
# Linux and macOS only. Docker Desktop on Windows does not need this.
export NEMA_UID="$(id -u)" NEMA_GID="$(id -g)"
node scripts/setup.mjs --lang en
```

The wizard checks dependencies, builds from source, starts the services, and guides model setup. It preserves an existing `.env`. Keep the host daemon running, then open [localhost:3000](http://localhost:3000). Read-only check: `node scripts/setup.mjs --lang en --check`.

Until the daemon's agent runtime is set up, the empty home page shows a checklist, a workspace shows a dismissible banner, and the composer notes when a message would run on the default account that is not set up; they stop advising once a check reads configured. "Configured" only means the command and its local credential file exist in a usable format on the machine running the daemon, not that the token is valid or a task will succeed. On a remote hub, act on the machine that runs the daemon, not in the browser; start it there with `npx @nema-project/nema@<hub version> daemon --hub <hub URL>`.

On a host whose only egress is a proxy, `nema config set proxyEnv forward` lets Claude Code and OpenCode tasks use the daemon's proxy environment to reach the API. Forwarding is off by default; see [proxy configuration and rollback](docs/guide.en.md#models).

**Without cloning.** Each release from `v0.1.6` attaches a `docker-compose.yml` whose hub and web images are pinned to that release. Releases produced by the multi-architecture workflow support `linux/amd64` and `linux/arm64`; Docker selects the host architecture automatically. Older release tags are unchanged and may lack arm64. Install the host daemon at the same version with `npm i -g @nema-project/nema@<version>`: hub, web, and daemon must match, and nothing upgrades on its own. The step-by-step script, upgrades, and ports are in the [installation guide](docs/guide.en.md#source-installation) and [Web / Compose requirements](docs/guide.en.md#requirements).

### Remote hub (multi-user)

The remote hub is an opt-in form for a small team on a trusted network. One standalone hub serves the team, backed by PostgreSQL and the web UI; each person runs their own daemon on their own machine, and model credentials and repository checkouts stay on that person's machine. Nothing changes for single-user installs: without `NEMA_HUB_REMOTE=1` the hub behaves exactly as before, and the desktop never enables this form.

> **Trusted network only.** The remote form is supported on a LAN or your own VPN only. The hub does not terminate TLS and manages no certificates. Never expose the hub directly to the public internet.

| Variable | Meaning |
| --- | --- |
| `NEMA_HUB_REMOTE=1` | Enables the remote form. Standalone hub only. |
| `NEMA_HUB_ALLOWED_HOSTS` | Comma-separated hostnames or `host:port` values the hub answers to, for example `hub.example.lan`. Loopback (`127.0.0.1` / `localhost`) is always allowed; anything else is refused with 403. Ignored unless the remote form is on. |
| `NEMA_HUB_HOST` | Address the hub binds, for example `0.0.0.0` inside the container. The Compose file already binds `0.0.0.0`; the default for a standalone hub stays `127.0.0.1`. |
| `NEMA_WEB_ORIGIN` | Comma-separated web origins allowed to call the hub with credentials. It must include the origin of the web page the browser actually uses, for example the web page's origin when served through the same TLS-terminating reverse proxy as the hub, `https://nema.example.lan`. |
| `NEMA_HUB_PUBLIC_URL` | Public origin of the hub as remote daemons must reach it, for example `https://hub.example.lan`. Set it when a TLS-terminating reverse proxy sits in front of the hub; without it, daemons use the address from their own connection, which is `http://` behind such a proxy. |
| `NEMA_HUB_URL` | (Web container) The hub URL the browser uses. In the remote form set it to the hub's LAN address. |

With Compose, the hub and web ports are published on `127.0.0.1` by default. To serve the LAN, publish them on the LAN interface: change the hub `ports:` entry, and for the web set `NEMA_WEB_BIND` to a LAN address, or serve the web through a reverse proxy. Set `NEMA_WEB_ORIGIN` in `.env` to the origin of the web page and `NEMA_HUB_URL` to the address the browser uses to reach the hub. Publishing only the hub port leaves the login page unreachable from other machines.

Setup order: start the hub with the remote variables set; create the first account with the one-time bootstrap token the hub writes to `<dataDir>/bootstrap-token` (mode `0600`, path in the hub log; under Compose, `docker compose logs hub` or `${NEMA_DATA_HOST_DIR:-~/.nema/data}/bootstrap-token`) via `POST /api/auth/bootstrap`; sign in at the web login page with the `userId` (`usr_…`) from that response as the account; invite the next person (`POST /api/auth/invites`, accepted with `POST /api/auth/invites/accept`, whose response carries their `userId`; accepting is API-only for now, with no web page); add them to the workspace (`POST /api/workspaces/:id/members`); each person registers their own daemon from **App settings → Daemons** (`nema daemon register --hub <hub URL>`, then `nema daemon --hub <hub URL>`). Only workspace members can read a workspace; host-level routes are hub-administrator-only, and any other signed-in account gets 403.

The session cookie is always `Secure` in the remote form, so the browser must reach the hub over `https`, through the deployer's own reverse proxy. The web login page must be served over HTTPS too in the remote form — the same reverse proxy can serve it — because a login page delivered over plain HTTP on the LAN can be altered to steal passwords, and the hub's HTTPS does not protect that page. A trusted VPN only protects the network connection; it does not replace HTTPS: over plain `http://` on a LAN hostname — even through a VPN — the browser still sees HTTP and never sends the cookie back, so sign-in cannot stick. `http://localhost` still works for loopback development, because browsers treat localhost as a secure context. The session cookie is `SameSite=Lax`, so the web page and the hub must be on the same site; cross-site deployments are not supported. With the hub at `127.0.0.1:4400`, open the web at `127.0.0.1:3000`: `localhost:3000` cannot sign in to that hub, because `localhost` and `127.0.0.1` are different sites. Full detail: [remote hub](docs/guide.en.md#remote-hub-multi-user).

## From discussion to delivery

Delivery is a loop: commit reports come back into the discussion.

1. **Discuss** — share notes and tradeoffs; review the agent's interpretation. Use `/thread` for a separate discussion.
2. **Connect** — bind a local repository under **Workspace settings → Repositories** to bring committed code into the conversation.
3. **Prepare** — enable `superpowers`, select active requirements, and generate a work package with a spec and plan. Resolve blocking questions.
4. **Approve** — review the package, then let your coding agent retrieve it. Editing or regenerating a package revokes approval.
5. **Track** — bring commit reports and their Git evidence back into the discussion.

Type `@` to search knowledge entries, sent files, and topics across the workspace. With no keyword, use **Next mention candidates** or **Page Down** to browse older targets, eight per group per page, including targets beyond the first 500. Mentions are context pointers and do not change decisions.

```text
Discussion → Requirements + decisions → Approved spec + plan → Coding agent
                      ↑                                           │
                      └──────────── Commit reports ────────────────┘
```

In a bound code repository, a coding agent retrieves the package with `nema wp list` and `nema wp get W-1`. See [CLI reports and hooks](docs/guide.en.md#workflow); desktop installs use the [bundled CLI launcher](docs/guide.en.md#desktop).

> **`verified` comes in two kinds.** *Commits checked*: the cited commits exist, are on main, and touch the claimed files. It does not mean tests passed. *Accepted*: you confirmed the requirement yourself.

<a id="data-privacy-and-known-limitations"></a>

## Your data and its boundaries

- **Stored locally.** Desktop data lives in `~/.nema/desktop`. Web / Compose uses PostgreSQL and local knowledge Git repositories.
- **Models receive context.** Chat, knowledge, attachments, and code returned by tools go to your selected model provider. Local storage does not mean offline inference.
- **Extensions are yours to switch.** Enable, disable, install, or remove extensions, skills, and MCP servers on the Plugins page. The Installed section counts rows that cannot be used. A skill says when a runtime is missing something, or when its name does not match its folder. MCP tools are not offered to the agent in this release.
- **GitHub is opt-in.** The plugin uses your signed-in local `gh` and is limited to bound repositories. Writes need a separate workspace opt-in.
- **The code graph downloads on demand.** Graphify, which indexes repositories for code search, is not bundled. The first graph action, such as binding a repository, shows its size and asks before downloading it from its upstream sources into `~/.nema/runtime/graphify/`; every file is checked against the lock shipped with Nema (an upgrade, and a repair of an upgraded copy, against the candidate lock recorded when that upgrade was resolved), and nothing downloads at startup. Declining or a failed download disables only the graph features. If an installed copy stops running, reinstall it from **Workspace settings → Code & plugins**, or with `nema components install graphify --force`. After upgrading Nema Room, a previously installed copy is disabled when its lock no longer matches the one shipped; reinstall it once from that page to resume graph features — graphs already generated in your workspaces are unaffected. **App settings → Components** has mirrors, an offline switch, and, while Graphify is installed, an update check that reads version metadata from `pypi.org` by default, while the bundled wheels come from `files.pythonhosted.org` (automatic at most once a day; the manual **Check for updates** button is not rate-limited) with an explicit upgrade and a revert to the bundled version. Air-gapped machines can import a pack made elsewhere with `nema components pack` and `nema components import`. npm and Compose host daemons use the same flow. See [code graph component](docs/guide.en.md#components).
- **Built for local use.** You can create and revoke read-only share links for one workspace knowledge base; link tokens are stored hashed, never in plain text. There is still no public multi-user authentication; the opt-in remote hub above adds accounts for a trusted network only. Multi-device sync, managed backups, and hosted team accounts are not available yet.
- **Messages record their author.** A single user sees no change, and older messages are not backfilled. A display name set in App settings → General reaches the model only when a workspace has two or more members, and share pages never show people.

More: [storage, backups, and limitations](docs/guide.en.md#data) · [plugins, skills, and MCP](docs/guide.en.md#models) · [attachments](docs/guide.en.md#attachments). A copy of this source repository is not an application-data backup.

<a id="model-runtimes"></a>
<a id="development-and-upgrades"></a>

Source development: `npm run dev -w apps/web` explicitly enables `NEMA_SHARE_SOURCE_DEV=1` and binds web to `127.0.0.1`. Only in development, a missing wrapper peer header falls back to the actual private TCP peer. Production still requires the wrapper header; this option does not enable public sharing.

## Documentation and feedback

| Resource | Contents |
| --- | --- |
| [User guide](docs/guide.en.md) | Installation, model setup, desktop operation, CLI, backups, and upgrades |
| [Technical reference](docs/reference.zh-CN.md) · 中文 | Commands, work-package formats, plugins, and implementation details |
| [Contributing](CONTRIBUTING.md) · 中文 | Development setup, repository layout, and checks |
| [Agent development guide](AGENTS.md) | Shared conventions for local and remote coding agents |
| [Desktop build guide](scripts/desktop/README.md) | Native builds, bundled tools, and packaging |
| [Roadmap](ROADMAP.md) · 中文 | Stabilization priorities and acceptance evidence |
| [Changelog](CHANGELOG.md) | Changes across releases |

Found a bug or have an idea? [Open an issue](https://github.com/Nema-Project/nema-room/issues/new/choose) with your OS, installation method, and redacted errors. Contributions in English, Chinese, or Japanese are welcome.

For security concerns, use [private vulnerability reporting](https://github.com/Nema-Project/nema-room/security/advisories/new) and read the [security policy](SECURITY.md). Do not disclose sensitive details in public issues or PRs.

---

[MIT](LICENSE) © Nema-Project contributors. Third-party notices: [archify](vendor/archify/VENDORED.md) · [superpowers rules](vendor/superpowers-rules/VENDORED.md).
