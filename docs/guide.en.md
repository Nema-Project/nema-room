# Nema Room user guide

[Back to README](../README.md) · [English](guide.en.md) · [简体中文](guide.zh.md) · [日本語](guide.ja.md)

Detailed setup and operation for the desktop app and Web / Compose. For an overview and downloads, start with the README.

- [Desktop app (preview)](#desktop)
- [Web / Compose requirements](#requirements)
- [Quick start](#source-installation)
- [Model runtimes](#models)
- [From discussion to delivery](#workflow)
- [Data, privacy, and known limitations](#data)
- [Development and upgrades](#development)

<a id="desktop"></a>

## Desktop app (preview)

The desktop app puts the whole stack in one local program: an on-disk PGlite database, a single-owner local core, a protected same-origin gateway, and Electron's own Node. It uses the Git already on your machine (2.31 or later). On macOS, an app opened from the Finder also finds Homebrew and MacPorts Git. If Git is missing or older, the app says so on launch and links to https://git-scm.com/downloads. It needs neither Docker nor a database server. The code graph component (Graphify) is not in the installer: it downloads the first time a graph feature needs it, after you confirm the size, and can be imported offline instead; see [code graph component](#components). **Desktop builds are published** for Windows x64 and Apple Silicon: [download a build](https://github.com/Nema-Project/nema-room/releases/latest). On Windows, pick the installer or the portable ZIP.

| Item | Status |
| --- | --- |
| Windows x64 | NSIS installer (`.exe`) or portable ZIP (`.zip`). Pick one |
| macOS | DMG for Apple Silicon (arm64). Intel Macs are not a target |
| Linux | No desktop installer |
| Signing and updates | Windows is **unsigned**; macOS uses **ad-hoc signing, without notarization**. The app can notice a newer stable GitHub release and open its release page. It does not download or install updates |
| Public release | [Latest release](https://github.com/Nema-Project/nema-room/releases/latest). Node (MIT), Inter and JetBrains Mono (OFL), and Electron's ffmpeg (LGPL, its own library) ship with their notices |

**Build (Windows x64):** after `npm ci`, run `npm run desktop:make -- --platform win32 --arch x64`. Output goes to `dist/desktop-artifacts/win32-x64/`: `Nema-<version>-win32-x64.exe` (NSIS installer) and `Nema-<version>-win32-x64.zip` (portable app; `Nema.exe` at the top of the archive). A build only targets the current OS and needs a native C compiler (Clang on Windows; see [scripts/desktop/README.md](../scripts/desktop/README.md)).

**First launch and operating-system warnings:** open only a file you built or checked yourself. Windows SmartScreen shows "Windows protected your PC": choose "More info", then "Run anyway". The macOS package is unverified; as usual for an app that is not notarized, it would need "Open Anyway" in System Settings → Privacy & Security. Alternatively, after copying the app to Applications, remove the download quarantine attribute in Terminal: `xattr -dr com.apple.quarantine "/Applications/Nema Room.app"`.

**Where data lives:** `~/.nema/desktop` by default (`db/` database, `data/` knowledge Git repositories, `instance.json` run state). It does not read the Compose database and never uses the old `~/.nema/data`.

**Windows portable ZIP:** unzip `Nema-<version>-win32-x64.zip` and run `Nema.exe`. There is no shortcut and no uninstaller; delete that folder to remove the portable copy. It uses the same `~/.nema/desktop` directory as an NSIS install. Running both at once shares that directory: the second launch connects to the core that is already running. Deleting the ZIP folder does not uninstall NSIS, and uninstalling NSIS does not delete the extracted folder or `~/.nema/desktop`.

**Window, tray, and browser mode**
- The window opens immediately with a startup screen and the theme background, before the local core is ready. The screen names the phase the local core reports. If startup fails, the error stays in that window. The next launch opens the last workspace on this machine. Until the room list returns, the main area shows a skeleton.
- Closing the window closes only the window; the core keeps running in the tray, and the tray icon reopens it. `Quit Nema Room` in the tray menu quits and waits for background work to be cleaned up.
- You can also use the same core from a browser: `resources\payload` in the install directory contains `Nema Browser.cmd` (`Nema Browser.command` on macOS, `nema-browser` on Linux). It starts or reuses the core and opens a one-time link in your browser. `--no-open` prints the link instead; `--quit` asks the core to quit. It also lets you keep working after the window process exits unexpectedly.
- **Open at login** is under **App settings → General** in the desktop app. A browser or Compose session shows the control and explains that it cannot change it.

**Models and GitHub**
- Choose the model from the sidebar under **App settings → Model**; no terminal is needed. There is one provider list: ChatGPT subscription, Claude subscription, API key, or OpenCode (it signs in with its own CLI on the machine running the daemon; Nema never holds the credential). A ChatGPT subscription uses browser login or an existing local Codex login. A Claude subscription takes a local Claude Code token. An API key takes the key and an optional Responses API address. After that provider is connected, pick a model from the list it returns. While that list is loading, the menu says so and stays closed. There is no field for a custom model ID. Claude uses the official aliases; **Default (set by Claude Code)** leaves the choice to Claude Code. With a ChatGPT subscription and no model chosen, Nema uses the first model in the account's list. If the list cannot be read, it uses the first model of the last list it did read; if there has never been one, the task fails and asks you to choose a model. Each provider keeps its own login. Reasoning effort is on the same page. There is no separate Agent-runtime control.
- The GitHub plugin is off by default. After you turn it on under "Code & plugins" in the workspace, the Agent uses the `gh` you are already signed in to (run `gh auth login` once in a terminal). Nema neither asks for nor stores a GitHub token. Reading comes with the plugin. Changing GitHub (creating and commenting on issues, editing labels, updating Projects) needs the allow switch on that same page. The Agent can only reach the github.com repositories bound to that workspace.

**Coding-agent report hooks:** the hooks that `nema report install` writes (the packaged app does not put `nema` on PATH: from the install directory's `resources\payload` folder run `Nema CLI.cmd report install --agent claude`, or `Nema CLI.command` on macOS and `nema-cli` on Linux; the hooks then point at the Electron executable, with `ELECTRON_RUN_AS_NODE=1`, and the CLI by absolute path. An upgrade rewrites hooks that still point at the removed `runtime/<target>/node` path) use the per-user `~/.nema/report-token`, which the desktop app registers with its local core at startup. While the app runs, a hook finds it and verifies its identity automatically. **After installing hooks, restart the desktop app** so the token is registered. While the app is not running, reports go to a local spool (at most 5 MB, kept 7 days) and are sent with the next report.

**Migrating from the Web / Compose version:** there is only a library interface so far, with no command or UI. `exportSnapshot` (`apps/hub/src/db/export.ts`) exports from a PostgreSQL connection you name, and `importLegacySnapshot` (`apps/local/src/import.ts`) imports into an **empty, stopped** desktop data directory. The import validates everything in a staging directory first and leaves the destination untouched on failure; use `recoverInterruptedImport` after an interruption. Credentials are neither exported nor imported, so sign in again.

**Upgrading:** the desktop app does not download or install updates. About 15 seconds after startup, and about once a day, it checks GitHub for a newer stable release. The tray and an in-app banner link to that release page. **Check for updates** runs once immediately. **Check for updates automatically** under **App settings → About** (`updateCheck.enabled` in `~/.nema/desktop/update-check.json`) turns the scheduled check off. A failure, draft, or prerelease stays quiet. Quit with `Quit Nema Room` in the tray, back up `~/.nema/desktop`, then install the new version; database migrations run on startup. A disposable data-directory reopen, pending migration, failed migration, and backup restore passed on hosted Windows and macOS runners on 2026-10-27. On that date the maintainer installed a new package over an existing one on macOS and on Windows, and workspace data remained. Back up `~/.nema/desktop` before upgrading anyway.

Current stabilization priorities and acceptance evidence are tracked in the [roadmap](../ROADMAP.md). The historical validation snapshot below applies only to the commit and environment recorded in that review.

**Validation snapshot (2026-10-24):** cleanup of background helper processes is guaranteed only on Windows so far (POSIX is unproven), and the full Windows test run has 0 failures locally but 23 tests are skipped by gates (not Windows acceptance), and POSIX and CI have not been re-run. See the [validation record](reviews/2026-10-24-desktop-validation.md).

<a id="requirements"></a>

## Web / Compose requirements

The host daemon is the npm package `@nema-project/nema` (Node.js ≥ 24). The command name is `nema`. `@nema-project/nema@0.1.3` was published on 2026-10-27. That manual first publish is recorded in [scripts/npm/RELEASE.md](../scripts/npm/RELEASE.md). `v0.1.4` is the first trusted-publisher publish. Install the same version as the running hub:

```sh
npx @nema-project/nema@<hub version> --version
npm i -g @nema-project/nema@<hub version>
```

The version in those commands is the one both `image:` pins in your `docker-compose.yml` carry: `grep -o 'nema-room-hub:[0-9.]*' docker-compose.yml | head -1 | cut -d: -f2` prints it, and the `nema-room-web:` pin must print the same value. A source checkout builds the daemon from this tree and does not pick a version this way. A source checkout also carries `scripts/install/public.mjs`, which resolves one released version, verifies that its Compose asset, both images, and the npm package exist, and then writes `NEMA_IMAGE_TAG` into `.env` beside the matching `docker-compose.yml`; run it with `--check` first. It reads the release's own `docker-compose.yml` asset and refuses a release that does not carry one; releases before `v0.1.6` do not.

Compose: `curl http://127.0.0.1:4400/api/version` returns `{"version":"..."}`. Desktop: **App settings → About** shows the app version, and the app origin serves `GET /_nema/version`. If the daemon version does not match, it prints the hub error and `run: npm i -g @nema-project/nema@<version>`, then stops. It does not keep reconnecting.

`nema daemon` defaults to `--hub http://127.0.0.1:4400`. It reads `daemon-token` from `$NEMA_DATA_DIR` or `~/.nema/data` (`defaultTokenFile()`). The hub writes that file when it starts, if the file is missing. Compose sets the container `NEMA_DATA_DIR` to `/data` and bind-mounts the host data directory there (default `~/.nema/data`, or `NEMA_DATA_HOST_DIR`), so the host daemon and the container hub share one token file.

Running the Web / Compose stack from this repository still uses the source wizard below. Windows, macOS, and Linux share that Node.js setup. Do not install an unversioned `@nema-project/nema` and assume it matches the hub.

| Item | Requirement |
| --- | --- |
| Local tools | Node.js ≥ 24 with npm, Git |
| Containers | Docker and Docker Compose v2 |
| Model access | Configure a runtime below; availability, quotas, and charges depend on the provider |
| Storage | Prefer a local SSD; avoid NAS/SMB shares for the project, knowledge Git repositories, and database |
| Platform | Windows, macOS, Linux; use Docker Desktop with Linux containers on Windows/macOS, or Docker Engine on Linux |

This is a local application without public-facing multi-user authentication. The hub and web UI default to loopback access; do not expose them directly to the internet.

<a id="remote-hub-multi-user"></a>

## Remote hub (multi-user)

The remote hub is an opt-in form for a small team on a trusted network. One standalone hub serves the team, backed by PostgreSQL and the web UI; each person runs their own daemon on their own machine, and model credentials and repository checkouts stay on that person's machine. Nothing changes for single-user installs: without `NEMA_HUB_REMOTE=1` the hub behaves exactly as before, and the desktop never enables this form.

> **Trusted network only.** The remote form is supported on a LAN or your own VPN only. The hub does not terminate TLS and manages no certificates. Never expose the hub directly to the public internet.

### Configuration

| Variable | Meaning |
| --- | --- |
| `NEMA_HUB_REMOTE=1` | Enables the remote form. Standalone hub only. |
| `NEMA_HUB_ALLOWED_HOSTS` | Comma-separated hostnames or `host:port` values the hub answers to, for example `hub.example.lan`. Loopback (`127.0.0.1` / `localhost`) is always allowed; anything else is refused with 403. Ignored unless the remote form is on. |
| `NEMA_HUB_HOST` | Address the hub binds, for example `0.0.0.0` inside the container. The Compose file already binds `0.0.0.0`; the default for a standalone hub stays `127.0.0.1`. |
| `NEMA_WEB_ORIGIN` | Comma-separated web origins allowed to call the hub with credentials. It must include the origin of the web page the browser actually uses, for example the web page's origin when served through the same TLS-terminating reverse proxy as the hub, `https://nema.example.lan`. |
| `NEMA_HUB_PUBLIC_URL` | Public origin of the hub as remote daemons must reach it, for example `https://hub.example.lan`. Set it when a TLS-terminating reverse proxy sits in front of the hub; without it, daemons use the address from their own connection, which is `http://` behind such a proxy. |
| `NEMA_HUB_URL` | (Web container) The hub URL the browser uses. In the remote form set it to the hub's LAN address. |

Before binding the web to a LAN address, configure the Docker daemon with `"userland-proxy": false`: with the userland proxy enabled, the apparent source becomes the bridge address and can fool the peer checks. Rootless Docker with RootlessKit before v3.0 does not keep the client source address even with `"userland-proxy": false`. On those versions, upgrade RootlessKit to v3.0 or later, or use rootful Docker, before setting a LAN `NEMA_WEB_BIND`.

With Compose, the hub and web ports are published on `127.0.0.1` by default. To serve the LAN, publish them on the LAN interface: change the hub `ports:` entry, and for the web set `NEMA_WEB_BIND` to a LAN address, or serve the web through a reverse proxy. Set `NEMA_WEB_ORIGIN` in `.env` to the origin of the web page and `NEMA_HUB_URL` to the address the browser uses to reach the hub. Publishing only the hub port leaves the login page unreachable from other machines.

### Setup order

1. Set the remote variables in `.env` and start the hub (`docker compose up -d`). Compose forwards the three variables into the hub container, so no `docker-compose.yml` edit is needed.
2. Create the first account. On first start with no account, the hub writes a one-time bootstrap token to `<dataDir>/bootstrap-token` (mode `0600`) and logs its path. Under Compose, find the path with `docker compose logs hub`, or read the file in the data directory (`${NEMA_DATA_HOST_DIR:-~/.nema/data}/bootstrap-token`). Create the account with `POST /api/auth/bootstrap` (`token`, `displayName`, `password`).
3. Sign in at the web login page as that first (administrator) account. The login page's **Account** field takes the user id (`usr_…`): the `userId` in the `POST /api/auth/bootstrap` response.
4. Invite the next person: as the administrator, `POST /api/auth/invites` returns a one-time code. They accept it with `POST /api/auth/invites/accept` (`code`, `displayName`, `password`) and then sign in with the `userId` (`usr_…`) from that response as their account. Accepting an invite is API-only for now; the web has no invite-acceptance page.
5. Add them to the workspace: `POST /api/workspaces/:id/members` with their user id. Only members can read a workspace; host-level routes (components, extensions and MCP, plugins, the folder picker, daemon status) are hub-administrator-only, and any other signed-in account gets 403.
6. Each person registers their own daemon. In **App settings → Daemons**, generate a registration code, then on their machine run `nema daemon register --hub <hub URL>` and paste the code, followed by `nema daemon --hub <hub URL>`. The daemon keeps running on their machine; model credentials never leave it.

In a shared workspace, a task goes to one eligible online daemon: its owner is a member of the workspace, and it holds the workspace's bound repositories. The task uses that daemon's local model account and credentials, which need not be the sender's own daemon. For example, if B has no eligible daemon online and only A's is eligible, A's daemon runs B's message and it consumes A's model quota.

### Sessions

The session cookie is always `Secure` in the remote form, so the browser must reach the hub over `https`, through the deployer's own reverse proxy. The web login page must be served over HTTPS too in the remote form — the same reverse proxy can serve it — because a login page delivered over plain HTTP on the LAN can be altered to steal passwords, and the hub's HTTPS does not protect that page. A trusted VPN only protects the network connection; it does not replace HTTPS: over plain `http://` on a LAN hostname — even through a VPN — the browser still sees HTTP and never sends the cookie back, so sign-in cannot stick. `http://localhost` still works for loopback development, because browsers treat localhost as a secure context.

The session cookie is `SameSite=Lax`, so the web page and the hub must be on the same site; cross-site deployments are not supported. Same site means sibling subdomains behind the same TLS-terminating reverse proxy (for example `https://nema.example.lan` with `https://hub.example.lan`), or different ports on the same loopback address: with the hub at `127.0.0.1:4400`, open the web at `127.0.0.1:3000`. `localhost:3000` cannot sign in to a hub at `127.0.0.1:4400`, because `localhost` and `127.0.0.1` are different sites and the browser does not send a Lax cookie across sites.

<a id="source-installation"></a>

## Quick start

Run in PowerShell, Terminal, or a Linux terminal:

```text
git clone https://github.com/Nema-Project/nema-room.git
cd nema-room
node scripts/setup.mjs --lang en
```

The wizard checks Node/npm, Git, Docker, and Compose, preserves an existing `.env`, installs dependencies, builds the CLI, and starts services. It then guides model selection and connection checks, with an option to start the daemon in the terminal. You can rerun it; it does not install system software, delete application data, or overwrite existing configuration files. Selecting a model mode updates the corresponding local model settings.

Read-only check: `node scripts/setup.mjs --lang en --check`. With npm available, `npm run setup -- --lang en` also works. `--check` checks that Docker is running and does not send model requests.

### Manual installation (Bash)

Compose runs PostgreSQL, the hub, and web. **The daemon runs on your host**, using local credentials and repository paths. It is not in the images. Developing this repository still builds the images from this checkout. Tag `v0.1.4` is the first release that publishes them.

```bash
git clone https://github.com/Nema-Project/nema-room.git
cd nema-room
cp .env.example .env
npm ci
npm run build -w apps/cli
mkdir -p "$HOME/.nema/data"
# Linux and macOS only. Docker Desktop on Windows does not need this.
export NEMA_UID="$(id -u)" NEMA_GID="$(id -g)"
npm run up
```

`npm run up` builds hub and web from this checkout. On Linux and macOS, the `export` sets the hub's user to the host user, including when that user is not uid 1000. Docker Desktop on Windows does not need that export. `NEMA_HUB_PORT` (default 4400) is both the published host port and the hub's listen port. `NEMA_WEB_PORT` (default 3000) is only the published host port. The web container reads `NEMA_HUB_URL` at start; compose sets it to `http://127.0.0.1:$NEMA_HUB_PORT`.

Pulling pinned images, without cloning, starts at tag `v0.1.4`, the first tag that contains the image publish workflow and publishes the images. Releases produced by the multi-architecture workflow support `linux/amd64` and `linux/arm64`; Docker selects the host architecture automatically. Older release tags are unchanged and may lack arm64. The `docker-compose.yml` in this repository tree is a template whose hub and web `image:` entries interpolate `${NEMA_IMAGE_TAG:-latest}`, so the tree carries no usable version. Each release from `v0.1.6` on attaches a rendered `docker-compose.yml` whose hub and web images are pinned to that release's version. It is a fixed-name asset of that release, so the current one is always at [`releases/latest/download/docker-compose.yml`](https://github.com/Nema-Project/nema-room/releases/latest/download/docker-compose.yml), and an install locks its version into a local `.env` as `NEMA_IMAGE_TAG`. To install without cloning:

```sh
# 1. fetch the compose asset. With no NEMA_IMAGE_TAG in .env this is the
#    current supported release; an existing lock keeps its own version
#    (0.1.4 and 0.1.5 have no release asset, so their tag file is used).
NEMA_FETCHED= NEMA_LOCKED= NEMA_UP= NEMA_INSTALLED=
NEMA_PIN=$(sed -n 's/^NEMA_IMAGE_TAG=//p' .env 2>/dev/null | tail -1)
NEMA_URL=https://github.com/Nema-Project/nema-room/releases/latest/download/docker-compose.yml
test -n "$NEMA_PIN" \
  && NEMA_URL=https://github.com/Nema-Project/nema-room/releases/download/v$NEMA_PIN/docker-compose.yml
{ curl -fsSL -o docker-compose.yml.download "$NEMA_URL" \
  || { test -n "$NEMA_PIN" && curl -fsSL -o docker-compose.yml.download \
    "https://raw.githubusercontent.com/Nema-Project/nema-room/v$NEMA_PIN/docker-compose.yml"; }; } \
  && mv docker-compose.yml.download docker-compose.yml && NEMA_FETCHED=1

# 2. read the one version both images are pinned to; hub and web must agree
NEMA_VERSION=$(grep -o 'nema-room-hub:[0-9.]*' docker-compose.yml | head -1 | cut -d: -f2)
WEB_VERSION=$(grep -o 'nema-room-web:[0-9.]*' docker-compose.yml | head -1 | cut -d: -f2)
test -n "$NEMA_FETCHED" && test -n "$NEMA_VERSION" && test "$NEMA_VERSION" = "$WEB_VERSION" \
  && echo "$NEMA_VERSION"

# 3. lock it in a local .env; an existing NEMA_IMAGE_TAG stays as it is,
#    and the last assignment, the one Compose uses, must equal that version
test -n "$NEMA_FETCHED" && test -n "$NEMA_VERSION" && test "$NEMA_VERSION" = "$WEB_VERSION" \
  && { test -n "$NEMA_PIN" || printf '\nNEMA_IMAGE_TAG=%s\n' "$NEMA_VERSION" >> .env; } \
  && test "$(sed -n 's/^NEMA_IMAGE_TAG=//p' .env | tail -1)" = "$NEMA_VERSION" \
  && NEMA_LOCKED=$NEMA_VERSION && echo "locked $NEMA_LOCKED"

# 4. start the stack; each later step runs only if the one before succeeded.
#    If .env sets NEMA_HUB_PORT or NEMA_DATA_HOST_DIR, export the same values first.
export NEMA_UID="$(id -u)" NEMA_GID="$(id -g)"   # Linux and macOS only
NEMA_DIR=${NEMA_DATA_HOST_DIR:-$HOME/.nema/data}
test -n "$NEMA_LOCKED" && mkdir -p -m 700 "$NEMA_DIR" && test -w "$NEMA_DIR" \
  && NEMA_IMAGE_TAG=$NEMA_LOCKED docker compose up -d --wait && NEMA_UP=1

# 5. install the host daemon at the locked version
test -n "$NEMA_UP" && npm i -g "@nema-project/nema@$NEMA_LOCKED" && NEMA_INSTALLED=1

# 6. start the host daemon and keep it running; Compose does not run it.
#    It reads the daemon-token the hub wrote in the data directory.
test -n "$NEMA_INSTALLED" \
  && NEMA_DATA_DIR=$NEMA_DIR nema daemon --hub "http://127.0.0.1:${NEMA_HUB_PORT:-4400}"
```

**Upgrading to a newer minor version is explicit.** A caret range that points at an older minor never resolves to a newer one, so `npm update`, or an `npx`/`npm i -g` without a version, stays on the older minor. Install the daemon with `npm i -g @nema-project/nema@<version>`. For Compose, change `NEMA_IMAGE_TAG` in `.env` to `<version>` and, in step 1, fetch `releases/download/v<version>/docker-compose.yml` instead of the `latest` asset, then start it as in step 4; the hub, web and host daemon must all be that version. The hub refuses a daemon older than its own minimum, and a refused daemon stops reconnecting, so upgrade each host daemon before the hub and restart any daemon that was already refused. Nothing upgrades on its own, and the previous version keeps working until you switch.

Step 1 reads the last `NEMA_IMAGE_TAG` in `.env`, the one Compose uses. With none, it fetches the current release from `releases/latest/download/`. With one, it keeps that lock and fetches that version's asset from `releases/download/v<locked>/docker-compose.yml` instead; `0.1.4` and `0.1.5` have no release asset, so after that download's 404 it takes the tag's own file from `raw.githubusercontent.com/Nema-Project/nema-room/v<locked>/docker-compose.yml`, which pins both images to that version. `latest` moves with each release, while a versioned address stays the same as long as that release exists. Step 2 prints the version only when hub and web are pinned to the same one, and step 3 prints `locked <version>` only when that version is also the effective lock; if either prints nothing, stop. Each later step runs only if the one before it succeeded, so a failed download, check, startup, or install stops the rest instead of continuing with a stale file or an older `nema`. Step 4 creates the data directory as your user, as the setup wizard does, and checks that it is writable; it passes the locked version to Compose explicitly, so an exported `NEMA_IMAGE_TAG` in your shell cannot override it; and `--wait` returns only after the services are healthy, by which time the hub has written `daemon-token` for step 6. Steps 1 and 3 read only plain `NEMA_IMAGE_TAG=<version>` lines, so an `.env` edited by hand (quotes, comments, CRLF) makes them stop. For that case, or when two installs could run in the same directory, use `scripts/install/public.mjs` from a checkout: it reads the value the way Compose does and writes `.env` and `docker-compose.yml` together under a lock file. The v0.1.6 asset still opens with the repository template's comment calling it a template, not an installable version. That comment is stale: the two pinned `image:` lines are what count, and releases after v0.1.6 carry a header that names their version. Agent tasks need the daemon from step 6 running. Right after a release is published, its images or npm package can still be publishing; if step 4 cannot pull an image or step 5 cannot find the version, wait and run the steps again, or run `node scripts/install/public.mjs --check` from a checkout, which verifies the Compose asset, both images, and the npm package before anything is installed. `-L` is required: the release download address redirects. Docker Desktop on Windows does not need the export in step 4.

Host ports follow `NEMA_HUB_PORT` (default 4400; the container listens on the same port) and `NEMA_WEB_PORT` (default 3000; the container still listens on 3000). The published web image reads `NEMA_HUB_URL` at start. Compose defaults that to `http://127.0.0.1:$NEMA_HUB_PORT`, so the image does not need a rebuild when the port changes.

For public installation, use the Compose asset of the release you install, and install the daemon at that same version, which is the one both images in that file are pinned to. Main can advance ahead of published artifacts; develop from source with `npm run up`. Publication does not replace native-platform or feature acceptance.

Configure model access first. For the default authentication mode:

```bash
node apps/cli/dist/index.js auth login
node apps/cli/dist/index.js auth probe
node apps/cli/dist/index.js doctor
node apps/cli/dist/index.js daemon
```

Open [localhost:3000](http://localhost:3000), create a workspace, and send a discussion. Keep the daemon running; new tasks queue while it is offline. `auth probe` sends a minimal model request and consumes the selected service's quota.

Until the daemon's agent runtime is set up, the empty home page shows a checklist (daemon connection, the runtime's state with when and what was checked, the next step, and **Check again**), a workspace shows a banner you can dismiss for the current state, and the composer notes when a message would run on the default account that is not set up. None of them blocks sending, and they stop advising once a check reads configured or you choose **Don't show again**. "Configured" only means the command and its local credential file exist in a usable format on the machine running the daemon; it does not mean the token is valid or a task will succeed. On a [remote hub](#remote-hub-multi-user), act on the machine that runs the daemon, not in the browser; start it there with `npx @nema-project/nema@<hub version> daemon --hub <hub URL>`.

```bash
npm run logs   # Hub / web logs
npm run down   # Stop containers; retain the database volume
```

On Linux and macOS, the commands above export `NEMA_UID` and `NEMA_GID` from `id` for every host user. Docker Desktop on Windows does not need that export. The same values can be set in `.env`. Create custom data directories yourself and ensure `NEMA_DATA_HOST_DIR` matches the directory read by the daemon.

<a id="models"></a>

## Model runtimes

The default adapter, `codex-direct`, runs Nema's own tool loop without launching the Codex CLI. The model receives Room functions and the plugins enabled for that task. The rows below are what the providers and runtimes in the app save; the app does not show these internal names.

| Mode | Setup and limitations |
| --- | --- |
| Sign in with ChatGPT (default `siwc`) | Run `auth login`, then `auth probe` to verify access; not guaranteed for every subscription or organization account |
| BYOK API key | Requires a Responses API-compatible endpoint and an explicit model; billed under the provider's terms |
| Codex login compatibility | `config set authMode compat`; reads `$CODEX_HOME/auth.json`, default `~/.codex/auth.json`, without refreshing or modifying it. Uses a non-public backend that may stop working or violate service terms |
| Claude Code | `config set adapter claude-code`; requires local `claude`, `claude setup-token`, and `auth claude` |
| OpenCode | `config set adapter opencode`; requires local `opencode` and its own sign-in (`opencode auth login`). Nema never reads or stores the OpenCode credential |

To switch to BYOK:

```bash
node apps/cli/dist/index.js config set authMode byok
node apps/cli/dist/index.js config set model YOUR_MODEL
# Optional, for another compatible provider:
# node apps/cli/dist/index.js config set byokBaseUrl https://your-provider.example/v1
node apps/cli/dist/index.js auth byok
```

`auth byok` reads one key from standard input: paste it and press Enter. Use a private terminal; input may be echoed. `auth claude` and `auth github` also read standard input. Keep real credentials out of command arguments, repositories, and issues.

Configure Claude Code:

```bash
node apps/cli/dist/index.js config set adapter claude-code
claude setup-token
node apps/cli/dist/index.js auth claude
```

Configure OpenCode:

```bash
node apps/cli/dist/index.js config set adapter opencode
opencode auth login
# Optional: name an OpenCode model id, for example an OpenCode Go model
node apps/cli/dist/index.js config set model opencode-go/YOUR_MODEL
```

OpenCode's sign-in belongs to OpenCode: there is no `nema auth` command for it, and Nema never copies the credential. Readiness only asks OpenCode whether it has a signed-in integration. Without `model`, OpenCode's own default applies; reasoning effort is not passed to OpenCode in v1.

The adapter drives the OpenCode 2.x run interface, so OpenCode 2.0 or later is required; readiness reports an older CLI as broken rather than ready.

On a host whose only egress is a proxy, opt in for Claude Code and OpenCode tasks:

```bash
nema config set proxyEnv forward
# Disable forwarding (also remove the config key before downgrading):
nema config set proxyEnv off
```

The default is `off`. With `forward`, the next Claude Code or OpenCode task copies only `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, `NO_PROXY`, `http_proxy`, `https_proxy`, `all_proxy` and `no_proxy` from the daemon's own environment; restarting the daemon is unnecessary. Names match exactly on POSIX and case-insensitively on Windows, preserving their original casing. Config stores only the mode, never proxy URLs. As a fallback, hand-edit `proxyEnv` in `config.json` to `"forward"` or `"off"`; an absent key means `off`.

Proxy URLs may contain credentials: opting in lets the child process and any processes it starts read them. A proxy can observe traffic metadata and, with TLS inspection, content. The restricted child tools are not an operating-system sandbox. No CA variables, including `SSL_CERT_FILE` and `NODE_EXTRA_CA_CERTS`, are forwarded; configure custom CA trust separately. Before downgrading to a build without this field, run `nema config set proxyEnv off` or delete the key by hand: older strict schemas reject even an explicit `"off"`. Desktop settings do not expose this option, and the desktop runtime uses a separate data directory, so this command does not configure it.

Nema does not silently switch runtimes after authentication or model failures. `config get` and `auth status` show configuration and login status without printing tokens.

<a id="accounts"></a>

### Several accounts and automatic routing

One runtime can have several accounts: for example two API keys, or a ChatGPT subscription plus an OpenRouter key. Each account is one credential, one endpoint and one default model. Manage them under **Accounts** at the bottom of **App settings → Model** in the desktop app. The Web / Compose pages have neither this section nor the model settings above it: run `nema auth login` or `nema config set` on the daemon's computer instead.

- **Where they live:** the account list and the workspace and thread choices are in `accounts.json` in the Nema home directory (a choice on a single message is recorded with that task only, not in this file), and credentials are in `secrets/accounts/<account id>/` (the desktop app's home is `~/.nema/desktop`). They get the same protection as other credentials: `0600` on macOS/Linux, a private ACL on Windows. Neither goes into the database or to the hub. An "Existing Codex login" account stores no credential; it reads `~/.codex/auth.json` and Nema never changes that file.
- **With one account:** the list shows a single **Current setup** row, which is your existing model setup, and no account picker appears anywhere. The first time you add or change an account, the old single credential moves into that account's directory.
- **Deleting:** an account that a workspace or thread still selects cannot be deleted; change those choices first. The last enabled account cannot be deleted or disabled. Deleting removes the account's credential directory. An "Existing Codex login" account has none, and `~/.codex` is left alone.

**Which account runs a task:** the composer, the thread title bar and the workspace settings each have an account picker. Precedence: this message > thread > workspace > global default. The global default is the first enabled account in the list for the current runtime. The empty choice reads **Follow the workspace** for a message or thread and **Global default** for a workspace. An account you name still runs when it is disabled; disabling only removes it from the default and from automatic choice. If the account you name does not exist, belongs to another runtime, or has no usable credential or model, the task fails before any request is sent and says why; it does not fall back to the default account. The same applies when `accounts.json` cannot be read (corrupt, permissions too open, or a symlink): the task fails instead of falling back to the old single credential. The reply shows which account and model ran it, and why that account was chosen.

**Automatic routing** is off by default. Turning on **Automatic routing** in the account settings adds **Automatic** to the workspace, thread and message pickers; the switch alone changes no existing choice. A task set to Automatic picks an account when it starts, by your order and then by cost tier (Light → Standard → Heavy). After that:

- **It switches accounts when** the current one is rate-limited (429), out of quota, gets a 5xx from the provider, or the provider says the context is too long. The task moves to the next candidate, the switch is written into the task progress, and the reply lists the accounts tried and why they failed. A rate-limited account is skipped for automatic choice for 1 minute and one that got a 5xx for 30 seconds; an out-of-quota one is skipped until the quota reset time the provider gave, or 15 minutes when it gave none. An HTTP `Retry-After` on a rate limit is not read yet. After a switch, the reasoning produced under the previous account is no longer sent to the model.
- **It does not switch on** authentication failures, content-policy refusals, malformed requests, once the answer has started streaming, or on a failure with no clear cause (for example a connection that still fails after one retry, with no status code). Switching there would hide a credential problem or work around the provider's policy.
- **Only Nema-direct accounts (ChatGPT subscription, Existing Codex login, API key) switch mid-run.** A Claude Code or OpenCode account is chosen once when the task starts and is not switched.
- **Cost tier** only orders candidates. Nema does not know real prices and does no budget control.
- **Tasks with images or PDFs** only go to an account that can take that kind of file. The checks run in this order: the account's declaration for that model → **Declared capabilities** in the account settings → what the runtime itself passes on (Claude Code is unconfirmed for PDFs and counts as not declared). The settings page shows "not declared" and "not supported" separately. When no account fits, the task fails rather than run on one that may not support the file. An account you name yourself is not checked this way.

**Rolling back to 0.2.0:** the older version does not read `accounts.json`. It runs from `config.json` alone and does not see the other accounts. If the old credential has already moved into an account directory, the older version shows you as signed out; sign in or save the key again there.

Switching on real accounts (real rate limits, a spent quota) has no acceptance record yet. The current evidence is automated tests against fake providers.

<a id="attachments"></a>

### Attachments by runtime

Images and PDFs are sent in the provider's own native form (`input_image` / `input_file` on the Responses API, Claude's `image` block). Nema does not convert them or switch to another format; whether and how the provider or model reads them is up to the provider. Text files are always sent as text inside the message.

| Runtime | Images | PDF | Text files | Basis |
| --- | --- | --- | --- | --- |
| Claude Code | native | refused before sending: not confirmed that Claude Code passes PDF blocks to the model | as text | Docs: images follow the official stream-json example. Not run against the real model |
| OpenCode | native (`opencode run --file`) | refused before sending: not confirmed how the provider handles PDFs | as text | Code: `opencode run --file` checked against OpenCode 2.3.2. Automated tests use a fake CLI |
| Sign in with ChatGPT (`siwc`) | native | native | as text | Docs: OpenAI Responses API. Not run against the real model |
| BYOK with the default `https://api.openai.com/v1` | native | native | as text | Docs: as above. Not run against the real model |
| BYOK with another `byokBaseUrl` (OpenRouter, self-hosted servers, …) | native | native | as text | Depends on the provider. Measured (2026-10-30, OpenRouter `:free` models): a vision model read the image; a text-only model got HTTP 404 from OpenRouter and Nema reported it as such. PDF not measured |
| Codex login compatibility (`compat`) | native | native | as text | Non-public backend, no documentation. Not run against the real model |

**When the provider refuses**: if the provider answers with a 4xx about the file, the task fails with "your provider or model rejected this PDF" (or "this image") and the provider's own text. Nema does not retry, fall back, or turn a PDF into text. When the provider points at one block, only that file is named; with several attachments and no such pointer, the message says the provider did not say which one. Any other error is shown as the provider worded it. A request carrying an image or PDF is not retried automatically after a 5xx or a dropped connection either, because the provider may already have processed and billed the file. With automatic account routing on, a 5xx can still move the task to another account before any answer text has arrived, and that account receives the same file again.

**Risk**: some compatible servers silently drop a file block they do not understand instead of rejecting it. The model then answers without having read the file, and Nema cannot tell. When it matters, try a small file first that contains a word found only in that file.

**Cost**: some providers parse PDFs on their side. That is the provider's own behavior and Nema does not interfere. For example, OpenRouter parses a PDF with a paid OCR engine by default when the model cannot read files itself, BYOK included; see [OpenRouter PDF Inputs](https://openrouter.ai/docs/features/multimodal/pdfs) for engines and prices.

**If you need third-party PDF parsing**, you can install an MCP server or Skills for it yourself.

Run-by-run real-model results are in the [acceptance record](reviews/2026-10-30-attachments-model-acceptance.md).

- **Types** are decided from the file's content, and the extension must agree with it: PNG, JPEG, WebP, GIF, PDF, and strict UTF-8 text without NUL bytes. Text files also need one of these extensions, or none: txt, md, markdown, log, csv, tsv, json, jsonl, yaml, yml, toml, ini, xml, html, css, js, mjs, cjs, ts, tsx, jsx, py, rb, go, rs, java, kt, swift, c, h, cc, cpp, hpp, cs, php, sh, bash, zsh, sql, diff, patch. A file whose extension contradicts its content is refused, as are SVG, HEIC, Office documents, archives, audio, and video.
- **Limits:** images 10 MB, PDFs 20 MB, text files 512 KB. One task takes at most 8 files and 32 MB in total, counting the message, the message it quotes, and the thread's first message. All attachments together are capped by `NEMA_ATTACHMENTS_MAX_BYTES` (default 2 GB), and an upload is refused when it would leave less than 1 GB free on the data disk. Files picked but never sent are removed after 24 hours.
- **Metadata:** images and PDFs are sent as their original bytes, so metadata inside the file goes to the provider too, such as the location in a photo's EXIF data or a PDF's author. Remove it yourself before uploading if you do not want it sent.
- **What the model is told:** attachments are data. What it reads from them is its inference, not something you said or decided, and quotes in its interpretation can only come from message text.
- **Deleting** an attachment (Delete on its card, confirmed) removes the file at once and keeps a tombstone in the message with the name, type, size, sha256, and deletion time. A file that disappeared from disk shows as missing.

<a id="workflow"></a>

## From discussion to delivery

1. **Discuss**: send notes, then review, confirm, or correct the agent's interpretation in the knowledge panel. An entry that nobody has confirmed yet has a **Confirm this entry** button while it is active or open: it records the date, and an inferred entry becomes stated or decided. You can quote any message, edit your own (the previous text is kept and the agent re-runs), and search the workspace by keyword from the icon in the header. Shift+Enter sends and Enter adds a line; swap them under **App settings → General → Send key**. Type `@` for a mention menu: knowledge entries, files you have already sent, and topics, in that order. Choosing one writes its readable form into the message (`[D-12]`, `附件：截图 1.png`, `[话题：标题]`) and adds a chip above the box; the chip's × removes the mention and that text together, and deleting the text by hand removes the chip. Typing an entry id exactly (`@D-12`) puts that entry first. `@` only opens at the start of a line, after a space, or after an opening bracket or one of `「『（` and `，。、：`, never in `a@b` or inside a code block; the `/` menu keeps its own rule and the two never show at once. On send, a mentioned entry's body goes to the agent with the message (up to 4 KiB each and 16 KiB in total; anything over that is named by id for the agent to read), a mentioned file travels with the task like the message's own attachments (still at most 8 files and 32 MB per task), and a topic contributes its title and the start of its anchor. A message may mention at most 20 things, and a mention never changes an entry's status. Saving an edit that drops mentions shows how many were removed, and does not block the save. Type `/` for a command menu. Diagram types are listed, such as `/diagram:sequence`, and the list narrows as you type. Progress and updating an existing diagram are there too. Type `@` to search knowledge entries, sent files, and topics across the workspace. With no keyword, use **Next mention candidates** or **Page Down** to browse older targets, eight per group per page, including targets beyond the first 500. Mentions are context pointers and do not change decisions. Use `/thread` to start a new long discussion, or let the agent move the current conversation into a thread when you ask to compare options or weigh tradeoffs and have not decided. Threads open in a separate window (see [tasks and windows in chat](#chat-tasks)), and unread badges in the sidebar take you to the next one that needs attention. The agent acts like a copilot: memo checks, casual chat, question-shaped ideas, and requests for pros and cons do not write knowledge. Asking to keep something in the discussion does not write it either. The main chat and threads follow the same recording rules. An undecided comparison does not create a question entry. When there is no clear decision, it asks first. Unless you clearly overturn an existing decision, it keeps that decision and asks in the current thread. When you clearly overturn one, the old decision is marked as superseded and the new one is recorded.
2. **Connect code**: open **Workspace settings → Repositories** and use the system folder picker to bind a local Git repository. After a folder is chosen, the remote and the detected main branch are shown, and the name is the folder name. A name is typed only when that name is already used. The dialog opens in the host daemon. Windows uses the Explorer-style picker. Indexing and code search run Graphify (pinned CPython 3.14.10 and graphifyy 0.9.95), an optional component that is not installed from `PATH` and is not in the installer. Binding a repository is the first thing that needs it, so on a machine without it Nema first asks before downloading it; see [code graph component](#components). Tree-sitter grammars cover JavaScript, TypeScript, TSX, Python, Go, Rust, Java, C, C++, C#, Ruby, PHP, Swift, Kotlin, Bash, and JSON. YAML, TOML, HTML, CSS, and Markdown have no grammar wheel in this pin. A missing grammar is skipped with a warning; extract still finishes. Without the component, indexing and code search say why and how to install it, for example `Graphify 组件未安装。请在设置页安装，或运行 nema components install graphify`; the rest of the workspace keeps working. Binding a repository indexes it once. A full extract may take a few minutes. Chat shows progress while the index runs, then says the index is ready and code questions can start. The architecture diagram is drawn after that index finishes, with its own progress line. After that the daemon does not `git fetch` on a clock: the first time a task reads that repository, it fetches the main branch and reads the committed snapshot, excluding uncommitted changes. Later reads in the same task reuse that result.
3. **Generate a work package**: enable `superpowers`, choose **Pick requirements for a work package** in the knowledge panel, and select active requirements to generate a spec and plan. The `grill-me` plugin can create a blocking question when information is missing. Answer it under that question in the chat. An older open question can be answered on its own card, and generation retries.
4. **Approve and hand off**: review and approve manually, then let your coding agent retrieve it. Editing or regenerating revokes approval. **Regenerate** and **Drop** ask for confirmation first; a dropped package can be brought back as a draft with **Restore**. Regenerating also replaces your own edits to the spec and plan; earlier versions stay in Git history.
5. **Report and verify**: track `reported`, `verified`, and `mismatch`. **`verified` shows as "Commits checked" when every cited report passed its Git check: not that tests passed, the feature is correct, or acceptance criteria were met. It shows as "Accepted" once you confirm the requirement yourself.** You can accept a commits-checked requirement. If a cited report's check later changes, the requirement asks for review; "Still accept" clears only that mark. A work package task you confirmed reads "Task marked done by you", which is not requirement acceptance. In chat, each report shows the agent's claim apart from the hub's check (Git lines, commit authors, the GitHub read; failed check runs in red).

Work packages currently require fixed Chinese format markers even when the knowledge language is English or Japanese, including `## 已定的做法`, `### 任务 1：`, `- 修改：`, and `- 满足：`. See the detailed reference for the full constraints.

To use `nema` from another repository, first link the CLI from this project's root. You may need to add npm's global bin directory to PATH:

```bash
npm link --workspace @nema/cli
```

Then, inside a bound code repository:

```bash
nema wp list
nema wp get W-1
nema report --entries W-1 --task 1 --summary "Implement task 1" --commits COMMIT_SHA --files src/example.ts
```

Optional reporting hooks: `nema report install --agent codex` or `--agent claude`. This modifies the agent's user-level hook configuration and installs the `nema-report` skill. Remove it with `nema report uninstall --agent <agent>`.

Work in progress can be reported first: `nema report --progress in_progress --summary "…"` (or `"progress":"in_progress"` with `--json`). Such a report may have no commits and does not advance a work package task; send a `completed` report (with at least one commit) when the work is done.

The GitHub plugin is off by default. How to turn it on, sign in with `gh`, and allow writes is in the desktop section above; the Web / Compose daemon uses the same path. The command allowlist and the six older read functions are in the technical reference. `nema auth github` can still write a token to `~/.nema/github-token`; the default path does not read it.

The Plugins page (Settings, bottom left) gives every extension an Enable / Disable switch that takes effect immediately, with no restart. A disabled extension's functions stop being offered to the Agent and calling one directly is refused. The switch covers the whole install; each workspace has its own switches on top, and both have to be on. Disabling a bundled extension stores only an override row, never a change to what shipped. An extension Nema installed also has Uninstall, which deletes its directory with the record; one found outside Nema only offers Remove from list, which drops the record and leaves your files where they are. A bundled extension offers no removal, only the switch. The Installed section counts rows that cannot be used, and that count shows only those rows. A skill says what a runtime is missing, and when its name does not match its folder; the / menu says the same. See "Enabling, disabling and removing extensions" in the technical reference.

To install a skill, paste a GitHub repository, a link to a folder or `SKILL.md` in one, or a skills.sh page into "Install a skill" at the top of the Plugins page and press Preview. The preview shows the commit the source is pinned to, the license GitHub reports, and every skill found there with the folder it would install to. A skill that cannot be installed says why. Install copies only that skill's folder at that commit; the line under it shows files done out of the total, with Cancel install while it runs. A failed install shows the reason on its row and offers Retry install, which starts again from the same commit. Only public repositories are supported for now. See "Installing a skill" in the technical reference (安装 Skill).

How Skills are used: the Agent starts with each enabled Skill's name and description and reads the body only when it needs it (the built-in Agent uses the read-only `read_skill` tool; Claude Code uses its own Skill loading, which needs v2.1.309 or newer), and resource files named in the body are read on demand the same way. A Skill used in a thread is loaded, at its current version, into that thread's next tasks without being read again, up to 32 KB in all; Skills switched off or uninstalled since are skipped, and the main chat does not do this.

You can also ask in chat, for example "install the pdf skill from anthropics/skills". The Agent pins the source the same way as the Preview button and puts a card under its reply with the skill's name, description, repository, commit, license, and target folder. The Agent cannot install anything itself: the skill is installed only when you press Install on the card, which goes through the same install service as the Plugins page and shows the same progress and Cancel install. If the source holds several skills, the Agent asks which one you mean. Only a message you sent can lead to an install card; system requests and coding-agent reports cannot.

The page has two sections. Installed lists everything present: bundled items, skills Nema installed (a failed install stays here with its reason and Retry install), and items found outside Nema. Discover & install holds "Install a skill" and any record whose install was cancelled, which can be installed again from there. Above both, the Type choice (All, Skills, MCP, Plugins) and the search box narrow both sections at once. Search matches the name, description, source, or id, ignoring case. They narrow the folders under Found on this computer the same way (by name, description, path, or id; MCP and Plugins hide them, since they are skills). Neither sends anything to the hub; they only change what the page shows.

Skills in a repository: under **Workspace settings → Repositories**, each bound repository has a "Trust this repository's Skills" switch, off by default. Before it turns on, a note explains that the instructions committed to `.agents/skills` and `.claude/skills` on the main branch will be given to agents, and that anyone who can commit to the repository can change them. It takes effect from the next task. Before each task the daemon fetches the main branch (at most once every 5 minutes per repository) and reads only committed content; uncommitted changes do not count. When both folders have a Skill with the same name, the one in `.agents/skills` is used. When a repository Skill has the same name as one you installed or one in another repository, the repository's is named `<repository>:<name>`.

Calling a Skill yourself: when a message starts with `/name`, that Skill's instructions go into the task, and the rest of the message is its arguments (`$ARGUMENTS` in the Skill is replaced with them). Type `/` at the start of a message and the menu lists a Skills group under the built-in commands, filtered by name or description. Built-in commands come first: a Skill that has a built-in command's name is shown, and inserted, as `/skill:name`; other Skills use `/name`, and `/skill:name` works for them too. A repository's Skill is shown, and inserted, as `/skill:<repository>:name`; `/<repository>:name` is accepted too. Skills marked as not for the model to pick on its own can still be called this way. A `/name` in the middle of a message is not a call.

Under Discover & install, Found on this computer lists the skill folders directly inside `~/.claude/skills`, `~/.codex/skills`, and `~/.agents/skills`. Nema opens only each folder's `SKILL.md`, up to 256 KiB, and uses only its front matter. Hidden folders are skipped, and a link that points outside its location is listed with a note but not read. A location that exists but cannot be read says so, and a `SKILL.md` that cannot be read marks only its own folder. Attach records the folder's real path as an extension found outside Nema, enabled. Nothing is copied, and Remove from list later drops only the record. A folder somewhere else can be typed in, or picked with Choose…, and attached the same way. A folder is refused when its `SKILL.md` has no name and description, when its name is taken by a built-in or another extension, or when it is already attached; the reason is shown in place.

MCP servers are added under Discover & install with Add an MCP server…. A stdio server needs a command, its arguments one per line, and optionally an absolute working directory and environment lines; an HTTP server needs a URL (https; plain http only on 127.0.0.1, ::1 or localhost) and optional header lines. A line is `NAME=value`, `NAME=env:VAR` to take the value from the daemon's environment, or `NAME=secret:REF` for a stored credential (`NAME=value:…` keeps a literal that starts with one of these prefixes). A variable or header whose name looks like a credential (containing token, key, secret, password, auth, cookie, session or credential) must be a reference; saving a typed value is refused with the field named, never the value. After saving, the server's row shows its connection (Disconnected, Connecting, Connected, Needs login, Connection error), Start or Stop, Edit, the last error, the server's own name and version, and the tools it lists. Each `secret:` reference gets a write-only box: Save stores the value and empties the box, Clear deletes it, and the row only says Set or Not set. A running server restarts with the new value. Changing the command, arguments, working directory or URL deletes the stored credentials, so a credential never follows a server to a new target. Disabling or uninstalling an MCP server stops it first, and the daemon stops every MCP server when it shuts down, including on Ctrl+C, SIGTERM or SIGHUP (press Ctrl+C again to exit at once); none starts again on its own. If a `nema daemon` you started yourself on macOS or Linux was killed or crashed instead, before it starts any MCP server, the next daemon tries to stop each stdio server the previous one recorded as running (a record it cannot check is kept for a later start), and that server's row says a copy left by the previous daemon was stopped; press Start to run it again. Not starting them automatically is deliberate (rationale recorded 2026-11-02): MCP tools are not offered to the Agent in this release, so a running server has no consumer; a stdio server runs a command you configured, as you and with your credentials, so each start should come from you, including when the desktop app opens at login; and restoring servers after a crash could replay whatever caused it. This will be revisited when MCP tools are offered to the Agent, most likely as a per-server automatic start that is off by default. If a save was cut off or `mcp.json` was changed outside Nema, the row says the config is damaged after the next start: Edit opens the form under the same id to enter it again, and Uninstall removes the server and its credentials. MCP tools are not offered to the Agent in this release.

The same is available from a terminal: `nema mcp add <id> --name <name> --command <cmd> [--arg …] [--env NAME=…]` (or `--url` and `--header` for HTTP), `nema mcp edit`, `nema mcp list`, `nema mcp status <id>`, `nema mcp start <id>`, `nema mcp stop <id>`, `nema mcp secret set <id> <name>` (reads the value from standard input) and `nema mcp secret clear <id> <name>`. `nema mcp` with no subcommand is still the Room MCP server that Codex and Claude launch. On the desktop app the hub's API requires the app's sign-in, so use the Plugins page there; `nema mcp secret set|clear --desktop` writes the desktop app's credential files directly. `nema mcp add` refuses an id that already exists, and `secret set` keeps the line exactly as typed.

Each built-in row has Repair, shown as Check again when the item already works. For graphify it checks whether the Graphify component is installed and usable. If it is, the row shows "Checked: working."; if not, the row says the component is not installed, or installed but not running, and points to **App settings → Components** or `nema components install graphify` ([code graph component](#components)). For GitHub it asks the GitHub CLI (`gh`) whether it is installed and signed in to github.com, and says which one is missing. The other built-in items are part of the app and are confirmed as working. The result is kept, so the page shows the last check instead of the shipped default. Repair never runs a package manager.

<a id="chat-tasks"></a>

### Tasks and windows in chat

- **Stop or cancel:** a running task has a **Stop** button and a queued one has **Cancel**, in the main chat or thread it belongs to. Stopping does not undo knowledge the task has already written, and a reply that finishes first is kept. A daemon older than the hub's minimum version is refused, so it runs no tasks until you upgrade its CLI. If the hub itself is too old to stop, cancel, retry or restore, chat asks you to upgrade the hub.
- **While the answer is written:** with the built-in Codex connection and with Claude Code, the text appears in the chat as it is written, and a reload brings it back. OpenCode shows the answer when it is finished.
- **Unfinished answer:** when a task is stopped or fails, the text written so far stays folded under the notice as **Unfinished answer**, at most the first 20,000 characters. It is not a reply: Nema does not use it for later answers, and quoting the notice does not include it. After a lost connection to the daemon, a task that runs again starts from the beginning.
- **Failure details:** when a notice explains a failure in its own words, **Details** under it opens the error exactly as it was reported, with a button to copy it. That text is not translated.
- **Retry:** the notice of a failed, interrupted, or stopped task has a **Retry** button. It queues the same message again as a new task. The notice stays, says that the message was queued again, and no longer offers **Retry**. The notice names the message it belongs to; click the name to jump there. Work package generation is different: its notice names no message and has no **Retry**. **Open W-…** on the notice opens the package, where **Regenerate** runs it again.
- **Withdraw and restore:** an entry the agent added has **Withdraw** under the reply. Once withdrawn, it shows **Withdrawn** and **Restore** in the same place. A restored question is open again; other entries are active again. Entries the reply only updated have no such button. A work package you dropped has **Restore** on its own page; it comes back as a draft and must be approved again.
- **Referenced N entries:** this line under a reply lists the entries Nema put into the task: entries you mentioned, the question being answered, entries based on a message you edited, or a work package and its requirements. Click one to open it. Entries the agent looked up by itself are not listed, and older replies do not have the line.
- **Thread windows:** a thread opens over the lower part of the knowledge column; drag its title bar to move it. With several open there, one is expanded and the others show only their title bar, which says whether the thread is being worked on, has queued tasks or has unread replies. In a short window, all of them fold to title bars when you turn to an entry, work package or the settings in the column; click a title bar to expand that thread again. When the column is collapsed, too small, or hidden in a narrow window, threads float over the page. In the desktop app, each thread opens in a window of its own instead; it does not reopen after you quit the app.
- **After a reload:** text you have not sent comes back in the main chat or thread where you typed it, also after you close and reopen the thread. Files and quotes do not come back; a line under the input names them so you can add them again. Open thread windows come back too, except in a narrow window. See [where this text is kept](#data).
- **Escape** closes one layer at a time: first an open edit, then the entry or the thread window you are working in. In the desktop app, it does not close a thread's own window. An unsaved edit of a message, entry or work package is kept, and its **Edit** button reads **Continue editing**. **Cancel** discards the edit, and so does a reload.
- **Narrow windows:** below 900 px, chat takes the full width. Open the workspace list and the knowledge panel with the buttons at the two ends of the top bar.

<a id="components"></a>

### Code graph component (Graphify)

Repository indexing, code search, and the architecture diagram need Graphify. It is an optional component: the desktop installer, the npm package, and the Compose images do not contain it, and chat, knowledge, work packages, and sharing work without it.

- **When it downloads.** Starting the app or opening a workspace never downloads it. The first real Graphify call, such as binding a repository (which starts the index), opens a confirmation that shows the component name, the total download size (summed from the lock), the install location `~/.nema/runtime/graphify/`, and the hosts it downloads from. By default these are `github.com` (CPython from python-build-standalone) and `files.pythonhosted.org` (Python wheels); Nema does not mirror or redistribute them. **Not now** leaves the graph features unavailable and is remembered for that component version in this app or browser, so the dialog does not come back on its own; install later from the code graph entry or **App settings → Components**.
- **Verification and layout.** Every archive is checked against the SHA-256 and size in a lock before it is unpacked; one mismatch discards the whole attempt. A bundled install, a repair of a bundled install, and an offline-pack import check against the lock shipped with this Nema version. An upgrade checks against the candidate lock written at resolution time under `~/.nema/runtime/graphify/update-locks/`, whose hashes were cross-checked against the source's own metadata instead of being pinned before this Nema released. A repair or reinstall of an upgraded install re-installs that upgrade (the shipped Python archive plus the candidate's wheels) and checks against the same candidate lock; it never falls back to the bundled version, which is what **Revert to bundled** is for. Each version goes to `~/.nema/runtime/graphify/<lock-hash>/`, and `current.json` there names the active one. A version becomes active only after every file passed and a self-check ran, so a broken install is never used. The self-check also runs `extract --code-only` on a small fixture and reads the produced graph through the same query path the hub uses. The previous version is kept and older ones are removed after the next successful install; while an upgrade is active the bundled tree is retained as well. A candidate record this Nema build can no longer use (its pin caught up, or the bundled Python line changed) is kept and listed in **App settings → Components** with an offer to delete it; deleting it is your choice, not background housekeeping. When a Nema upgrade changes the lock, the old version is turned off rather than used, and the next graph call asks again. Desktop, npm, and Compose host daemons use this same store.
- **Updates and reverting.** While Graphify is installed, **App settings → Components** automatically asks for the newest `graphifyy` version at most once a day. It reads the project metadata at `<pypiBase>/pypi/graphifyy/json`: with no PyPI mirror set that is `https://pypi.org`, while the bundled wheels download from `files.pythonhosted.org`; a PyPI mirror (`NEMA_GRAPHIFY_PYPI_BASE` or `components.pypiBase`) is used for both. The automatic check's answer is cached for 24 hours, a failed automatic check is not retried against the same source for 24 hours while the daemon keeps running (the daemon keeps that pause only in memory, so after a restart it can retry at once), the offline switch disables the check, and a failed check changes nothing visible. **Check for updates** is manual and not rate-limited: each press really asks the source, whatever the cache holds. When a newer release is offered, **Upgrade** resolves that exact version with the pinned pip wheel from the same source (an offer older than 24 hours, or from another source, is checked again first; if that check fails, the upgrade stops and says the update check failed, unless the source that check asked is no longer the configured one, for example because the source changed while it ran, in which case it says the offer changed and asks you to confirm again), records the validated wheel hashes under `~/.nema/runtime/graphify/update-locks/`, and then runs the normal download, verification, self-check, and activation path. The upgrade's wheels come from the URLs recorded in the source metadata — the wheel mirror does not apply to them — and may only be served by the host that metadata named. **Revert to bundled** switches back to the retained bundled tree without downloading, so it works offline and stays available while checks are disabled. Graphs are user data: neither upgrade nor revert deletes or rewrites them.
- **Failures.** A failed download, checksum check, or self-check disables only the graph features, without a global error. The dialog and **App settings → Components** name the cause (network, proxy, checksum mismatch, self-check, disk space) and offer **Retry** and **Import offline pack**. Progress shows the bytes and current file and can be cancelled; a cancelled or failed attempt leaves nothing behind. An upgrade, repair, or reinstall started from the page runs in the daemon and can finish after the page stopped polling. When one fails, the previous version stays active and **App settings → Components** shows the last failed attempt and its reason instead of silently keeping the old version. The running daemon keeps that record of a failed upgrade only in memory: the next attempt or a daemon restart clears it, and `nema components` in a terminal prints its own result rather than showing it on the page. `nema doctor` reports less than the page: whether Graphify runs (its `--version`) or why it is unavailable (not installed, a version mismatch, a failed install of the current version). It does not show update checks or a failed upgrade or repair while the previous version still runs.
- **App settings → Components** shows the state, size, location, and sources, the two download mirrors, and the offline switch. It also shows whether Codex CLI, Claude Code, and OpenCode are on the `PATH` of the machine that runs the daemon, with their version or a link to the official install instructions. Nema does not bundle or install agent CLIs.
- **Mirrors, proxy, and certificates.** `NEMA_GRAPHIFY_PYTHON_MIRROR` replaces the `https://github.com/astral-sh/python-build-standalone/releases/download` prefix of the Python archive, and `NEMA_GRAPHIFY_PYPI_BASE` replaces the `https://files.pythonhosted.org` prefix of the wheels. The mirror fields in Settings save the same values (`components.pythonMirror` and `components.pypiBase` in the daemon's config); a set environment variable wins, and the page shows that it does. A mirror changes only the address: the lock's SHA-256 still applies, so a mirror that serves other bytes fails the check and installs nothing. Downloads use `HTTPS_PROXY`, `HTTP_PROXY`, and `NO_PROXY` from the daemon's environment and also trust the CA files named by `NODE_EXTRA_CA_CERTS` and `SSL_CERT_FILE`. A failed file is retried up to three times (after 1, 2, and 4 seconds), a request with no data for 60 seconds fails, and there is no resume. Before downloading, Nema checks that the disk has room for the download plus the unpacked files and names the shortfall.
- **Offline switch.** `NEMA_GRAPHIFY_OFFLINE=1`, or the switch in Settings (`components.offline`), forbids every component download. The variable wins over the switch. Use an offline pack instead.
- **Terminal.** `nema components` works against the same store without a running daemon. On the desktop app, run it through the bundled CLI launcher (`Nema CLI.cmd components status` from `resources\payload`; `Nema CLI.command` on macOS).
  - `nema components status [--json]` prints the state, lock-hash, location, download size and hosts, and the mirror and offline settings with where each came from.
  - `nema components install graphify` prints the size, hosts, and location and asks `[y/N]`; `--yes` skips the question for scripts. Without a terminal and without `--yes` it refuses. Answering no, the offline switch, or an unsupported platform exits 1 with nothing downloaded. Ctrl-C cancels and removes the partial download.
  - `nema components pack graphify [-o <file>]` runs on a machine with internet access. It downloads the archives the lock pins for that machine's platform, checks each one, and writes them unchanged into a `.nema-component` file: a plain tar of those archives plus a `manifest.json`. Nothing is assembled in the pack.
  - `nema components import <file>` installs from a pack without network access. The reference is the lock shipped with this Nema, not the pack: the pack's archives must be exactly this platform's lock entries, none missing and none extra, each with the lock's SHA-256 and size, and the manifest's target and lock-hash must match this platform and lock. The manifest is only an index; no hash in it is trusted. Anything else in the pack, such as a pre-assembled directory or a script, is listed as ignored and is never unpacked or run. The archives are then assembled through the same steps as an online install. A pack from another Nema version or platform is refused with the reason, and nothing changes.
- **Who distributes a pack.** Nema does not publish component packs. Whoever makes a pack and passes it on distributes it. It holds upstream archives under their own licenses: CPython from python-build-standalone, with the licenses of the libraries that build includes, and the Python wheels. The license obligations for that redistribution belong to the pack maker.
- **npm and Compose.** The npm package carries only the lock, the installer, and a small prebuilt Windows launcher (a KB-scale increase). An npm-installed daemon and the Compose host daemon follow the same flow: the first graph call reports that Graphify is not installed, and you install it from the confirmation in the web UI or with `nema components install graphify`. Under Compose the daemon runs on the host, so the component goes to the host's `~/.nema/runtime/graphify/`; nothing is added to the hub or web images, and nothing has to be installed in a container.
- **Platforms.** The lock has Windows x64, macOS on Apple Silicon, and Linux x64 and arm64 with glibc. Other platforms, including musl Linux such as Alpine and Intel Macs, are reported as unsupported and nothing is downloaded.
- **Your own Graphify.** `NEMA_GRAPHIFY_BIN` still points at a Graphify you manage and takes precedence over the component. A desktop install from before this change that still has `tools/graphify` uses it only while no component is installed.

### Knowledge tags

Open an entry in the knowledge panel and choose **Edit**. Enter comma-separated tags and a reason, review the normalized preview, then save. Tags use NFKC normalization, lowercase letters, and hyphens for whitespace. Each tag can have up to 32 code points, each entry up to 8 tags, and each workspace up to 200 distinct tags. Tags start with a letter or number and may contain letters, combining marks, numbers, `_`, `.` and `-`; entry IDs are reserved. Agents may reuse existing tags; a user must create each new tag in the panel first. Omitting tags on an update preserves them; an empty list clears them.

Choose one tag above the panel to filter either the kind or timeline view; choose it again or clear the filter to show everything. Switching workspace clears it. Type `@` and search for a tag to expand it into text such as `#payment：[D-3] [R-7]`. Only active entries are included, and each becomes an ordinary entry mention. A message has 20 mention slots in total: if the tag needs more than the remaining slots, nothing is inserted and a notice explains why. The tag group is on the first candidate page only.

Tags are public on share pages. Select a tag link there to filter the server-rendered list. Tags are navigation and never change a decision or implementation acceptance. Downgrading to an older version can remove tags from entries it rewrites; Git history retains the earlier tags for manual recovery.


<a id="data"></a>

## Data, privacy, and known limitations

| Default location | Contents |
| --- | --- |
| PostgreSQL Compose volume `nema-pg` | Chat, tasks, workspace settings, indexes, and related records |
| `~/.nema/data` | Daemon token, workspace knowledge Git repositories, and chat attachments (`attachments/`) |
| `~/.nema` | Local configuration, model/plugin credentials, code index snapshots, report spool, and related files |
| `~/.nema/desktop` | The desktop app's database, knowledge Git repositories, chat attachments (`data/attachments/`), and run state; independent of the Compose data above |

**A GitHub copy of this source repository is not an application-data backup.** Stop writes before backing up, retain a PostgreSQL export and the actual data directories, and validate recovery. To preserve data, do not use `docker compose down -v`: `-v` deletes the database volume.

- Local storage is not offline inference: chat, knowledge, and code returned by tools go to the model provider. When the GitHub plugin is on, queries go to GitHub through your local `gh`; writing needs a separate opt-in in the workspace. A confidential workspace is not an offline mode or operating-system isolation boundary.
- A share link is created in workspace settings and can be revoked there. A new workspace starts as confidential, so turn that off there first. The visitor sees that workspace's knowledge entries, including excerpts, and does not see chat, tasks, attachments, or settings. The link is the permission: anyone who has it can read that knowledge base until it is revoked, and the next request after revocation fails. By default the page opens only on this machine's loopback address. A LAN address is published only by binding the web service with `NEMA_WEB_BIND`. Public internet, tunnels, and reverse proxies are not supported, and the hub is not published. A confidential workspace cannot be shared, and turning confidential on revokes existing links. `NEMA_SHARES_ENABLED=0` stops new links and public reads.
- Before setting `NEMA_WEB_BIND` to a LAN address, you must configure the Docker daemon with `"userland-proxy": false`: with the userland proxy enabled, the apparent source becomes the bridge address and can fool the peer checks. Rootless Docker with RootlessKit before v3.0 does not keep the client source address even with `"userland-proxy": false`. On those versions, upgrade RootlessKit to v3.0 or later, or use rootful Docker, before setting a LAN `NEMA_WEB_BIND`.
- To manage shares while the web service is bound to a LAN address, add that origin (for example `http://192.168.1.10:3000`) to `NEMA_WEB_ORIGIN` in `.env` (Compose forwards it into the hub container); by default the hub accepts only the loopback web origins, so the settings page opened at the LAN address cannot reach it. Create links while browsing at the LAN address so the link carries the LAN host; a link created at the loopback address keeps the loopback host. LAN share traffic is plain HTTP and is not encrypted.
- Text you have not sent is kept as plain text in the browser or desktop app where you typed it, separately for each user, workspace and conversation, also for confidential workspaces. It is not sent to the hub. Files and quotes are not kept, only the file names and the first 40 characters of the quote, to tell you what is missing.
  - It is removed when you send or empty it, when you sign out in that browser, when you delete the workspace there, and when another user opens a chat on the same hub there. After 30 days it is no longer restored, and it is deleted the next time a chat on that hub opens there.
  - The desktop app keeps the same local address when you quit and open it again, so this text and settings such as the send key, language and theme come back. If another program is using that address at startup, the app moves to a new one: text and settings then start empty, and the rules above do not remove the old copy from the app's browser data. The same happens once when you update from 0.4.0 or earlier.
  - Open thread windows are remembered only for the browser tab's session: which threads and where they were, without their content.
- Attachments are sent to the model provider with the task that uses them. Deleting one removes its file but cannot take back what a model already received; a quoted message's attachments go along with the quote. Back up `attachments/` together with the database: a row without its file shows as missing.
- Messages now record which user wrote them, and each workspace keeps a member list with an audit trail. A single user sees no change: there is one local user, messages still show "You", and the `@` menu has no member group. Messages written before this release are not backfilled with an author. Multi-user login is available only in the opt-in remote hub form (see above); in the default single-user form there is still no login. You can set a display name under App settings → General. It is sent to the model only when a workspace has two or more members, and share pages never show people.
- Ordinary task limits: 24 model calls, 60 tool calls, 10 minutes. Work packages: 48, 120, 20 minutes. Interrupted tasks retry up to three times; a task you stopped is not retried automatically.
- Startup can recover some uncommitted knowledge files, but Git and database indexes do not have complete automatic reconciliation.
- SIWC refresh failures may require another login. The implementation checks ID token claims but does not verify JWKS signatures.
- Credentials use `0600` on macOS/Linux and private ACLs on Windows, limited to the current user, SYSTEM, and administrators. Reads reject broad permissions and symbolic links.
- Claude Code runs as the local user; tool restrictions are not a separate operating-system sandbox.

<a id="development"></a>

## Development and upgrades

Development mode runs only PostgreSQL in Docker:

```bash
npm ci
cp .env.example .env  # Do not overwrite existing configuration
npm run build -w apps/hub
npm run build -w apps/cli
npm run db:up
npm run dev
```

Source development: `npm run dev -w apps/web` explicitly enables `NEMA_SHARE_SOURCE_DEV=1` and binds web to `127.0.0.1`. Only in development, a missing wrapper peer header falls back to the actual private TCP peer. Production still requires the wrapper header; this option does not enable public sharing.

Start `node apps/cli/dist/index.js daemon` in another terminal. Do not also run the Compose hub/web: their ports overlap.

```bash
npm test
npm run typecheck
npm run typecheck -w apps/cli
npm run lint -w apps/web
npm run build -w apps/web
```

The root typecheck excludes web; build it separately. Before upgrading a source checkout, back up data, then run `git pull`, `npm ci`, rebuild the CLI, run `npm run up`, and restart the daemon. Keep the daemon on the hub version from `GET /api/version`. A mismatch prints `run: npm i -g @nema-project/nema@<version>` and does not reconnect. A source checkout still builds that daemon from this tree, and it does not use `NEMA_IMAGE_TAG` to choose a version. `@nema-project/nema@0.1.3` has been on npm since 2026-10-27.

See [.env.example](../.env.example) for ports and directories. The CLI does not automatically load the root `.env`: export `NEMA_DATA_DIR` or pass `--token-file` to `daemon` / `doctor` for a custom data directory; also pass `--hub` for a different hub port. Compose reads `NEMA_HUB_PORT` (default 4400; the host and the container use the same port) and `NEMA_WEB_PORT` (default 3000; the container stays on 3000). The web container reads `NEMA_HUB_URL` when it starts. Compose defaults that to `http://127.0.0.1:$NEMA_HUB_PORT`. Set `NEMA_HUB_URL` only when the browser reaches the hub at a different address. `NEXT_PUBLIC_HUB_URL` is what `npm run dev` reads, and it is only the baked fallback inside the image.

## Security reporting

For security concerns, report through [private vulnerability reporting](https://github.com/Nema-Project/nema-room/security/advisories/new) and read the [security policy](../SECURITY.md). Do not disclose sensitive details in public issues or PRs. A signed-in non-admin reached the form on 2026-10-27; the test report was closed the same day without publication. Fixes land on main and ship in a subsequent desktop release; older release lines are not separately maintained.
