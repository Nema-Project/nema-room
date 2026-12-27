# Changelog

Version sections on main may describe release preparation. A version heading and date do not establish that its tag, packages, images or installers are available; published versions and downloads are listed on the [GitHub Releases page](https://github.com/Nema-Project/nema-room/releases). Public installation instructions stay on an available version until the required artifacts are verified.

## [Unreleased]

## [0.4.6] - 2026-12-27

### Added

- A failure notice that leaves out the original error now has **Details** with that error and a button to copy it (#397)

### Changed

- The Japanese interface now says ナレッジ everywhere instead of mixing it with 知識 (#519)

- The minimum daemon version rises to 0.4.6: a daemon below 0.4.6 is refused with an upgrade pointer and stops reconnecting. Upgrade each host daemon to 0.4.6 before upgrading the hub, and restart a daemon the hub already refused so it connects again.

### Fixed

- On Windows, cancelling a Graphify install during its self-check, or a self-check that times out, now ends the running Graphify process at once instead of leaving it running or waiting for it to finish. (#378)

- The Copy buttons of failure details, commands and new share links now work in the desktop app (#397)

- Beside a long title in a chat chip, the kind takes two lines at most (#519)

- The confirm link of an entry no longer sits directly on the text below it (#519)

- In a narrow knowledge panel the words of the switch at the top no longer break; the switch moves below the title (#519)

- The actions of a plugin in the settings no longer run into each other (#519)

- Shared pages opened from the desktop app show their icon (#519)

- A shortened source excerpt in an entry now ends with “…” (#519)

- The tag filter of the knowledge panel has space between its tags and at the panel's edge (#519)

- Error messages from the built-in Codex connection and Claude Code no longer repeat the account's own credential

## [0.4.5] - 2026-12-26

### Changed

- The Chinese interface says 话题, 条目, 账户 and daemon throughout, the Japanese one スレッド, 項目 and マシン, and the mention menu names a thread in the language of the interface. (#519)

- An active entry that says "Not confirmed yet" has a button to confirm it, also when you stated or decided it; dropped, superseded and resolved entries no longer offer one. (#536)

- Share pages have margins, a readable line width and one line of details per entry; an entry page shows only the entry, with a link back to the list (#537)

- The minimum daemon version rises to 0.4.5: a daemon below 0.4.5 is refused with an upgrade pointer and stops reconnecting. Upgrade each host daemon to 0.4.5 before upgrading the hub, and restart a daemon the hub already refused so it connects again.

### Fixed

- On the first start with Docker Compose, the hub waits until the database has finished setting itself up, instead of sometimes failing its first connection and restarting. (#453)

- In a long chat chip the id and the buttons stay on one line. (#519)

- The explanation of confidential mode no longer promises something about cross-project suggestions, which do not exist: it says that share links are blocked and existing ones revoked. (#519)

- The language buttons stay readable at the smallest sidebar width. (#519)

- Long unbroken words in entry titles, thread titles and workspace names wrap instead of being cut off or pushing buttons out of the window. (#519)

- Plugin tags stay inside their box in a narrow window. (#519)

- A share link that is closed or wrong says so in the reader's language and tells them to ask the sender for a new one, instead of an English 404 page. (#519)

- Share pages show dates in a readable form in the reader's language, in UTC and marked as such, instead of raw timestamps. (#519)

- An entry made in a thread shows the time and an excerpt of its source message instead of a message id. (#519)

- On macOS, an MCP server left behind by a crashed daemon is stopped at the next start even if it changed its command line. (#528)

- "Confirm still valid" on an outdated source sets a new date even when the source did not change. (#539)

## [0.4.4] - 2026-12-25

### Changed

- The Chinese interface says 工作区 and Agent throughout, the Japanese one ワークスペース and エージェント, and a (?) beside the connection status in the sidebar explains it. (#406)

- In an entry, **Edit** is a normal button apart from the tabs, and **Generate work package** is below the text. (#408)

- The form for a new workspace says that it starts as confidential and that you can turn this off in the workspace settings. (#408)

- In the workspace settings, the explanations of confidential mode and of sharing open from a (?) button. (#408)

- The minimum daemon version rises to 0.4.4: a daemon below 0.4.4 is refused with an upgrade pointer and stops reconnecting. Upgrade each host daemon to 0.4.4 before upgrading the hub, and restart a daemon the hub already refused so it connects again.

### Fixed

- "Last confirmed" says "Not confirmed yet" until somebody confirms the entry, instead of showing the date it was added, also on share pages. (#408)

- Escape closes an open entry again after saving it, confirming it, or using another button in it (#467).

- The ids of related entries in an open entry now follow at once when one of them is dropped or restored (#467)

- Desktop: the logo in the title bar is visible in the dark theme (#473)

- The mark of a new code diagram in the chat now shows a word instead of "kind.diagram" (#473).

- After closing an entry opened from the knowledge list, the focus stays in the column, and the next Escape closes the docked thread (#473)

- The notice of a failed work package generation now opens the package, where Regenerate is, instead of offering a Retry that was refused (#473).

- When Claude Code gives up a half-written answer and asks again, the old text now leaves the chat, and Stop no longer keeps it (#494).

- While an answer is being written, the header of a table no longer shows as text with pipes before the table appears (#494).

- The built-in account's name is now shown in the interface language in messages, the account picker and Settings (#507).

- The model line under an answer no longer names the default account twice (#507).

- The notice of a model provider's error now names a next step, and new ones no longer mix a full-width colon into the English text (#507).

- Desktop: Quit closes the app when its local core dies during Quit, and the app starts no new core while it is quitting (#507)

- Quoting a notice now shows it in the interface language, above the input and in the sent message (#507).

## [0.4.3] - 2026-12-25

### Changed

- The minimum daemon version rises to 0.4.3: a daemon below 0.4.3 is refused with an upgrade pointer and stops reconnecting. Upgrade each host daemon to 0.4.3 before upgrading the hub, and restart a daemon the hub already refused so it connects again.

### Fixed

- Desktop: Quit closes the app when its local core has already died, instead of failing every time (#471).

- Opening a chat with many notices about stopped or failed tasks stays fast when the workspace has many tasks. The hub adds a database index at its first start; no data changes, and going back to 0.4.2 needs no step (#472).

- With the built-in Codex connection, a model that sends nothing for five minutes no longer ends the task; the task runs until its own time limit or Stop (#498).

- When a Codex, Claude Code or OpenCode task fails, the reason, such as a lost connection or the time limit, is now shown in the interface language (#499).

- Retry stays in place when the pointer or a tap reaches a failed message, so the first click retries instead of quoting. The OpenCode sign-in commands can be copied (#506).

## [0.4.2] - 2026-12-24

### Added

- With the built-in Codex connection and Claude Code (1.0.109 or later), the answer appears in the chat while it is written, and a reload brings it back. OpenCode shows the answer when it is finished (#407).

- When such a task is stopped or fails, the part of the answer it was writing stays folded under the notice as **Unfinished answer**, at most the first 20,000 characters. It is not a reply, and later answers do not use it (#407).

### Changed

- The minimum daemon version rises to 0.4.2: a daemon below 0.4.2 is refused with an upgrade pointer and stops reconnecting. Upgrade each host daemon to 0.4.2 before upgrading the hub, and restart a daemon the hub already refused so it connects again.

### Fixed

- When reading the Claude Code version fails, a later task tries again instead of leaving Skills off until the daemon restarts, and Stop works while the version is being read (#492).

## [0.4.1] - 2026-12-24

### Changed

- The minimum daemon version rises to 0.4.1: a daemon below 0.4.1 is refused with an upgrade pointer and stops reconnecting. Upgrade each host daemon to 0.4.1 before upgrading the hub, and restart a daemon the hub already refused so it connects again.

### Fixed

- Escape now closes only the message edit, entry edit or entry in front, not the whole thread window, and an unsaved edit is kept for "Continue editing" (#443).

- Unsent text in the main chat and in threads now survives a reload or closing the thread; files and quotes that could not be kept are named (#444).

- Thread windows that were open come back after a reload, except in a window too narrow for the knowledge column (#444).

- Stop, Cancel, Retry and Restore now say that the hub is too old and needs an upgrade, instead of "hub request failed (404)" (#445).

- In a short window, docked threads fold to title strips when you turn to an entry, work package or the settings in the knowledge column, so its buttons stay usable. Docked threads no longer cover the column's resize handle (#446).

- The title strip of a docked thread now says whether the thread is being worked on, has queued tasks or has unread replies, and its text is no longer cut in half (#447).

- On narrow screens reply counts stay on one line and all app settings tabs are visible. English counts read "1 task" and "1 open question", and resolved related questions are no longer struck through (#448).

- Queued messages stay recognizable in narrow chats and threads, each Cancel is named after its message, and keyboard focus stays in place after a cancel (#449).

- Stopped and failed notices name the message they belong to and jump to it, and say so when that message was queued again later. Cancelling a queued task has its own wording (#450).

- Input placeholders and inactive entries in the knowledge panel are now easier to read in light and dark; inactive entries are grey instead of faded, and dropped or superseded titles are struck through (#451).

- The desktop app now keeps its settings, such as the send key, language and theme, after you quit and open it again. The first start after updating still shows the defaults once (#462).

- Jumping to a message no longer moves the whole app up (#464).
- Save and Cancel of an entry or work package edit can be scrolled clear of docked threads (#464).
- Keyboard focus stays in the conversation after Retry (#464).

## [0.4.0] - 2026-12-23

### Added

- Chat and thread activity rows have a Stop button (Cancel for a waiting task) that stops the task and shows the stopped notice (#395, #396).

- A failed, interrupted, or stopped task now has a Retry button that queues its message again as a new task; the failure notice stays. To repeat a work package generation, use Regenerate on the package (#397).

- A withdrawn AI change in chat now shows "Withdrawn · Restore" in place, so the entry can be brought back (#398).

- A dropped work package now has a Restore button on its page; it comes back as a draft that must be approved again (#398).

- A new workspace now explains what Nema records and offers example messages that fill the input without sending; the knowledge column no longer repeats the "no workspace" hint, and the requirement picker reads as a button (#401).

- An agent reply now lists the knowledge entries it was given under "Referenced N entries"; click one to open it (#403).

- **App settings → General → Send key** chooses whether Shift+Enter (the default) or Enter sends in the message box (#405).

### Changed

- The working row now moves (unless reduced motion is on), shows the elapsed time, and is announced by screen readers (#392).

- Regenerating or dropping a work package now asks for confirmation first (#399).

- Windows narrower than 900px keep the chat full width and open the workspace list and knowledge panel as drawers from the top bar (#400).

- The thread window opens over the knowledge column instead of the chat, its input has its own "Reply in this thread…" placeholder, and corners and shadows follow one square, shadow-free style (#402).

- The minimum daemon version rises to 0.4.0: a daemon below 0.4.0 is refused with an upgrade pointer and stops reconnecting. Upgrade each host daemon to 0.4.0 before upgrading the hub, and restart a daemon the hub already refused so it connects again.

- codex-direct without a chosen model no longer falls back to a hard-coded model: it uses the first model of the account's last good model list, asks you to choose a model when there is none, and asks you to log in again when the login is rejected.

- The Claude Code default-model label no longer names a model version; choosing it still lets Claude Code pick its own default.

### Fixed

- Secondary text, sidebar labels, and the daemon online dot now meet WCAG AA contrast in the light theme (#389).

- The message composer and thread composer now show a visible border when focused (#390).

- Workspace rows get a keyboard-reachable ⋯ button for archive, unarchive and delete, chat search results are buttons reachable with Tab, and the column resize handles report their width range to screen readers (#391).

- English reply counts read "1 reply", the Japanese avatar label stays on one line, the "Inferred" tag no longer touches the entry title, and guide links in the readiness card and banner are no longer red (#393).

- The chat no longer jumps to the bottom while you read older messages; a "New messages ↓" button brings you back, and sending a message still scrolls down (#394).

- In web mode, the Model page in App settings now says it is desktop-only and names the CLI commands to use instead; when the settings service is only down for now, it offers a Retry button (#404).

- Thread windows no longer cover confirmation dialogs or App settings, an open entry leaves the chat readable in windows from 900 to 1200px, and "Regenerate" and "Drop" no longer touch (#400).

- Every queued task is now shown in its own conversation, also in threads, behind a running task and after a reload (#396).

- The main chat now opens at its real end when a recent message has a thread, and stays there when opening an entry makes it narrower (#394).

- Escape that closes the `@` or `/` menu, a dialog or an input method's suggestions in a thread window no longer closes the window and loses the unsent text (#402).

- A thread now opens at its newest message and follows new ones; while you read further up it stays put and shows "New messages ↓" (#394).

## [0.3.8] - 2026-12-22

### Changed

- The minimum daemon version rises to 0.3.8: a daemon below 0.3.8 is refused with an upgrade pointer and stops reconnecting. Upgrade each host daemon to 0.3.8 before upgrading the hub, and restart a daemon the hub already refused so it connects again.

### Fixed

- A cancelled Graphify self-check on macOS and Linux now force-stops a check command that does not exit within 5 seconds of the cancel, so the cancel always completes (#379).

## [0.3.7] - 2026-12-16

### Changed

- The minimum daemon version rises to 0.3.7: a daemon below 0.3.7 is refused with an upgrade pointer and stops reconnecting. Upgrade each host daemon to 0.3.7 before upgrading the hub, and restart a daemon the hub already refused so it connects again.

- Upgrade the web workspace's ESLint from 9.39.5 to 10.17.0. The flat config and the lint result are unchanged: the same 149 files are linted with the same single pre-existing `react-hooks/exhaustive-deps` warning and no errors. `eslint-config-next` stayed at 16.4.2 for this change because its peer range already admits ESLint 10 (#372 below then updated it to 16.4.6), but its transitive plugins (`eslint-plugin-react` 7.37.5, `eslint-plugin-jsx-a11y` 6.10.2, `eslint-plugin-import` 2.32.0) still declare an ESLint 9 peer range, so npm keeps a hoisted 9.39.5 copy for them while `npm run lint -w apps/web` runs 10.17.0 (#361).

- Move type checking and builds from TypeScript 5.9.3 to TypeScript 7: `tsc` (root `npm run typecheck`, `npm run typecheck -w apps/cli`, the `build` scripts of hub, local, and cli, and the Dockerfile's `npx tsc -b packages/shared`) is now the native 7.x compiler, installed under the `@typescript/native` alias. The `typescript` package name now resolves to `@typescript/typescript6`, the TypeScript 6.0 compatibility package, because typescript-eslint (through `eslint-config-next`) and Next.js still need the JavaScript compiler API that TypeScript 7 no longer ships; `apps/web` is therefore type-checked by `next build` with the 6.0 compatibility package, and root `tsc -b` still does not include web. The alias goes away once typescript-eslint supports TypeScript 7. Emitted JavaScript is byte-identical; declaration files differ only in the order of union and object members (#362).

### Fixed

- A cancelled component download no longer leaves a partial file behind when the cancel lands before the file has been opened; the installer now waits for the file to close before removing it (#367).
- Cancelling a Graphify install, repair or upgrade during its self-check now stops the running check at once on macOS and Linux instead of waiting up to two minutes for the check's own timeout. On Windows the self-check still finishes its current check first, then reports the cancel (#367).
- When an upgrade had to re-check for Graphify updates and that check failed, the Components page said the update source had changed even though it had not. It now says the update check failed; a real source change is still reported as before (#367).
- On the Components page, a component action (deleting an unused update record, install, cancel, upgrade, revert or an update check) that overlapped a mirror or offline-mode save no longer puts the older settings, download hosts or update status back on the page. The page reads the current state again, and if that read fails it shows the error instead of treating the offer as confirmed (#367).
- The Components page now offers to delete unused Graphify update records whatever Graphify's state is (not installed, failed or installing as well as installed), instead of only when the update section is shown (#367).

### Security

- Update `next` from 16.4.3 to 16.4.6 and `eslint-config-next` from 16.4.2 to 16.4.6, staying on the 16.4.x patch line (GHSA-mfr8-8qww-v76h, GHSA-vc7v-qv4w-wrv8, GHSA-7qx7-33qx-rqx2, GHSA-f3mh-rxg3-f5g2, GHSA-pc58-hwjq-p385, GHSA-rhh4-g77r-r9qj, GHSA-vvgp-ww4w-46vf) (#372).
- Update `hono` from 4.13.14 to 4.13.27 (range floor `^4.13.16`) in the hub and local runtime (GHSA-4m76-xfj5-7975, GHSA-h7mg-cq63-vhpq, GHSA-46wx-v44x-9hh2, GHSA-4h7h-rv7c-7m2v, GHSA-3gg2-335m-rxc6) (#372).
- Update `@hono/node-server` from 2.1.5 to 2.1.13 (range floor `^2.1.6`) in the hub and local runtime (GHSA-jpvv-r467-5p4w, GHSA-qv5m-9pm6-hqp3) (#372).
- Update `ws` from 8.22.0 to 8.23.2 (range floor `^8.23.0`) in the CLI and hub (GHSA-37g9-w4hg-h9qr) (#372).
- Refresh the transitive `cross-spawn` from 7.0.6 to 7.1.2 (GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh, GHSA-w3gc-668g-rf8f) and `semver` 7.x from 7.8.5 to 7.8.6 (GHSA-rfgr-cjwv-66j6) in the lockfile (#372).

## [0.3.6] - 2026-12-07

### Added

- Components: Graphify now checks PyPI for a newer graphifyy release (cached for 24 hours, disabled in offline mode) and lets you upgrade to the offered version, or revert to the bundled version at any time. Upgrades resolve the exact version with the pinned pip wheel, record the validated wheel hashes in a user-level candidate lock, and run the existing installer path, whose self-check now also produces and queries a small graph. Reverting switches back to the retained bundled tree without downloading; if that tree is missing, revert falls back to reinstalling the bundled version.
- Components: an upgrade or reinstall that fails in the background shows its reason in App settings → Components after polling stops, Revert stays reachable while update checks are disabled, and candidate update records this build can no longer use are listed there with an explicit delete offer.

### Fixed

- Fixed the dev `up` script Node.js version guard to require Node 24, matching the declared engines floor (it still accepted Node 22).

## [0.3.5] - 2026-12-04

### Added

- Add OpenCode as a third model runtime: `nema config set adapter opencode` runs tasks through a local `opencode run` subprocess, streaming its progress and final reply, honouring cancellation, the tool-call limit and the task timeout. `model` may name an OpenCode model id (for example an `opencode-go/...` model); when unset, OpenCode's own default applies (#345).
- OpenCode sign-in belongs to OpenCode. Readiness probes `opencode --version` and asks `opencode auth list` whether an integration is signed in; Nema never reads, copies or stores the credential, and there is no `nema auth` command for OpenCode (#345).
- Tasks on the OpenCode runtime get the Room MCP tools and the task's Skills; shell, file edits and other tools are denied by the run's own `opencode.json`. Images are passed with `--file`; text attachments are inlined; PDFs are refused with the existing "support unknown" code because their handling is not confirmed (#345).

### Fixed

- The version probe keeps a CLI that exits just before its deadline: when the probe child already exited 0, its version is reported instead of a timeout (#328).
- The hub publishes the offline transition when the live daemon connection closes on its own during an unrelated replacement, instead of holding the stale online state back (#331).
- Readiness replies are validated against the shared contract: a `checkedAt` that is not an ISO datetime is rejected, and responses carry `Cache-Control: no-store` so an intermediary cannot serve one caller's reply to another (#333).
- Saving model settings adopts the config the PATCH response returned as the saved state at once, so a failed read-back no longer leaves the previous provider shown as saved (#336).

## [0.3.4] - 2026-12-02

### Added

- First-run agent guidance: until the daemon's current agent runtime is set up, the empty home page shows a checklist (daemon connection, the runtime's state with when and what was checked, the next step and "Check again"), a workspace shows a one-line banner that can be dismissed for the current state, and the composer notes when a message would run on the default account that is not set up. Sending is never blocked. The banner and composer note stay away while the daemon is offline or its state is unknown, and all three stop advising once a confirmed check reads configured or "Don't show again" is chosen (#302).
- "Configured" only means that, on the machine running the daemon, the command answers `--version` and the account's local credential file exists in a usable format. It does not mean the token is valid or that a task will succeed. Steps are shown for the machine running the daemon; a person who does not own that daemon is only told whom to ask (#302).

### Changed

- The minimum daemon version rises to 0.3.4: a daemon below 0.3.4 is refused with an upgrade pointer. Upgrade daemons to 0.3.4 before upgrading the hub: a fleet still on 0.3.3 is refused as a whole once the hub moves to 0.3.4.

- Daemon and hub errors can now carry an optional error code with parameters (`RpcResponse.code`, `CodedError`, `DaemonRpcError.code`, and `{ error, code, params }` HTTP bodies), and the web shows coded errors in the selected UI language. Repository binding and preview, the folder picker, the mirror address check, daemon-offline errors, and a few hub-side errors (plugin settings, attachment delivery limit, work package and implementation confirmation) are the first to use codes (#299).
- Progress lines from a running task (account switches, tool calls, and Skill loading warnings, including repository Skill warnings) now carry codes as well, so the thread shows them in the selected UI language. An account switch reuses the same route-failure wording as the message route line (#299).
- Codes are optional everywhere and the protocol version is unchanged: an older daemon or hub that sends only text, or a code the page does not know, is shown with the original text as before.

- System messages in chat now follow the selected UI language: index ready/failed, interrupted and failed tasks, follow-up question cards, and the notes for system-started tasks (architecture diagram, diagram update, commits checked, commits without a report) carry a structured `meta.notice { code, params }`, and the web renders it from its catalog (#299).
- A failed task's message no longer has the account and model appended to its text; the page names them from the stored `meta.route`. A failure from the hub itself (older daemon without attachment or account support, missing work package) names its reason in the UI language; a daemon error is still shown as reported, inside the localised sentence, until the daemon sends error codes (#299).
- The stored fallback text of new system messages is English. The instruction text the model receives for system-started tasks is unchanged. Messages stored before this change are not migrated and render exactly as before (#299).
- The progress bar's "drawing the architecture diagram" label now follows the system message's notice code instead of matching its text; a message stored before this change, which has no notice, is still matched by its text (#299).

- A task that fails before it reaches the model, because of account routing, a credential, or the config file, is now shown in the selected UI language: no enabled or unknown account, automatic routing off or with no account available (with the accounts set aside and why), a missing or unusable login, key, token or model, an unreadable `accounts.json` or `config.json`, a Codex login that cannot be used, a credential file refused on Windows because its private ACL could not be verified, and a direct-login refresh that failed or was rate limited (#299).
- The daemon sends these failures with an optional `errorCode` / `errorParams` on `task.finished`, and the hub stores the code as the failed-task notice's reason. Commands and file names in the message (`nema auth login`, `nema auth byok`, `codex login`, `accounts.json`, …) stay as written in every language. An older daemon sends no code and its failures are shown as before; messages stored before this change are not migrated (#299).

- A task that fails because of an attachment now shows the reason in the selected UI language: an attachment the current adapter cannot take or cannot confirm it hands to the model (with the way out for that kind), a text attachment that is not a text file or not valid UTF-8, an attachment the hub no longer has or could not serve, one whose size or content does not match its record, and a provider or model that rejected an image or PDF (still quoting the provider's own text) (#299).
- The daemon sends these as optional error codes on the task result. File names in them are display names only. A hub's error text is not copied into a code, because it can name a server path. The stored message text is unchanged, and an older daemon, or a code the page does not know, is shown with that text as before (#299).

- Work package requests and edits are now refused in the selected UI language: generating without the superpowers plugin, a requirement, or a bound repository; approving a package that is not a draft or has no spec and plan; regenerating a finished package; confirming a missing or unconfirmable task; a package that is not found; and every plan-format problem found when you save a plan, including `修改` files missing on main. Protocol markers such as `### 任务 n：`, `- 修改：`, `- 新建：` and `- 满足：` stay as written in every language (#299).
- Mention refusals when sending or editing a message are also shown in the selected UI language: mention text that is not in the message, an inactive member, and an entry, attachment or thread that is not in this workspace (#299).
- The chat now shows the "generate work package" system task in the selected UI language. The model still receives the same instruction, and messages stored before this change keep their text and still lead to their package. The Agent still reads the same refusal text, and an older hub's errors are shown as before (#299).

- Replies to system-started tasks now name their language instead of following the hub's Chinese instruction text: a workspace with a fixed knowledge language (日本語, English, 中文) gets replies in that language; with "follow input", the reply uses the UI language of the request that started the task. Binding a repository (its first architecture diagram) and "Update" on a code diagram send the page's language for this (#299).
- A system task started without a UI language (an older web client, a commits-checked or commits-without-a-report note, or a work package generation) keeps the previous reply rule when the knowledge language is "follow input". An unknown language value in the request is ignored, not refused. Replies to user messages and coding-agent reports, and the language of knowledge entries, are unchanged; existing messages are not migrated (#299).

- A repository's last fetch failure in Settings is now shown in the page's language when the daemon recognises it (no `origin` remote, an invalid main branch name). The daemon sends an optional code with `repo.fetched`, and the hub keeps it in the existing `last_fetch_error` column as JSON `{ code, params?, text }`, with no schema change. A failure from git itself keeps git's own text (#299).
- A coding-agent report whose commit check could not run now shows the reason in the page's language when the failed call carried a code (daemon not connected, disconnected, timed out, or a method the daemon does not support). The code is stored beside the existing `checkError` text as `checkErrorCode` / `checkErrorParams` (#299).
- Values stored before this change, errors from an older daemon, and codes this page does not know are shown exactly as before. Nothing is backfilled or migrated (#299).

- `nema` now displays its terminal and Sign in with ChatGPT callback messages in English regardless of `LANG`. An unchanged work-package plan fetched with the previous Chinese instruction can be fetched again without `--force` (#299).
- New task failures for an unusable direct-login credential file may store the English fallback message. The app still uses the reason code to display the error in the user's language (#299).

- Knowledge-repo git commits now write their system-generated `Reason:` line in English by default, or in the workspace language when `knowledgeLanguage` is explicitly set to Japanese or Chinese: crash-recovery commits, user withdrawals, diagram restores, still-valid confirmations, implementation acceptances, diagram saves (including the restored-to-active suffix), and the work-package commits (creation, spec/plan writes and manual edits, approvals, drops, blocking on a question, code-inferred tasks, report progress, requirement commits-checked rollups, and acceptance re-review marks) (#299).
- Reasons already written into git history are never rewritten and still parse; a reason typed by a user or written by an agent is committed verbatim as before, and the stored requirement `evidence.note` field keeps its previous text (#299).

### Fixed

- Hub, daemon and web no longer copy the wording of the daemon-offline, unknown-method, version-skew, mirror-address and architecture-diagram texts they match on; producer and matcher share one constant, so translating these texts later cannot change HTTP status codes, the daemon's stop-on-version-skew, or the diagram progress label (#299). Behavior is unchanged.

- Fixed locale-triggered refetches overwriting fresh state: a failed catalog or agent lookup no longer leaves its error beside a successful retry, changing the UI language no longer flags an open entry edit as stale, a panel-started extension install keeps its progress and Cancel button, and a repository list response that arrives after a bind or removal no longer hides the change (a failed reread keeps the loaded list; a reread that resolves while a removal is pending, or after it succeeds, no longer restores the removed row) (#299).
- Hardened the Skill safe-read swap check to compare device, inode, size and modification time, so a file swapped during the read is refused when any of the four differs (#299).
- Raised the cap on localisable coded-text lists from 64 to 512 items, so a Skill load report with many warnings is shown in full in the selected UI language (#299).

- Restore withdrawn code diagrams to active through the API or when redrawing them with the agent.

- Show an agent’s live thinking and tool activity in the conversation where its task is running, including threads opened mid-task.

- Fixed a case where a damaged Codex login file could expose part of its contents in shared error details; error details no longer carry raw file, config or provider diagnostics.
- Fixed the repository and plugin settings lists reverting or hiding entries when the display language changed during an edit, and the readiness card forgetting a "don't show again" clicked in the first moments.

## [0.3.3] - 2026-11-26

### Added

- The remote hub is now available as an opt-in form for a small team on a trusted network (`NEMA_HUB_REMOTE=1`): one standalone hub serves several accounts, each person runs their own daemon on their own machine, and only the hub administrator may use host-level routes.
- A remote hub only answers Host values the deployer lists in `NEMA_HUB_ALLOWED_HOSTS`; loopback is always allowed and anything else is refused with 403. When set, `NEMA_HUB_PUBLIC_URL` tells remote daemons the hub's public origin, so a TLS-terminating reverse proxy no longer leaves them with an `http://` hub address.
- The default single-user behaviour is unchanged: without `NEMA_HUB_REMOTE=1` the hub behaves exactly as before, and upgrading changes nothing for installed components or existing single-user users.

### Changed

- The hub now keeps every connected daemon instead of only the newest. A daemon that connects no longer disconnects another daemon or interrupts its running task, and a daemon that disconnects returns only its own running task to the queue. The daemon status shows connected while any daemon is online.

- The hub no longer requires a daemon to report exactly the hub's version: any CLI at or above the minimum compatible version (0.3.3) is accepted, and a daemon below the minimum is refused with an upgrade pointer. Upgrade daemons to 0.3.3 before upgrading the hub: a fleet still on 0.3.2 is refused as a whole once the hub moves to 0.3.3.

- In a remote hub, a task is now only claimed by a daemon whose owner belongs to the task's workspace and which holds the workspace's bound repositories; other daemons leave the task queued, and the chat shows why it is waiting (no daemon online, no member daemon, or a repository no online daemon holds). Repository calls prefer the daemon that holds the repository and fall back to the newest owner daemon when none does. Daemons report the repositories they hold when they connect and after every repository sync.

- Give timeline system notices a labeled layout, show the repository separately in architecture task instructions, and highlight failures with copyable recovery commands.

- Workspace settings now has a dedicated Repositories section for linking repositories and managing their settings. Code & plugins shows Graphify and workspace plugins.

### Fixed

- A local hub no longer fails to start when `NEMA_HUB_PUBLIC_URL` holds a schemeless or otherwise invalid value: the remote-only setting is only parsed when `NEMA_HUB_REMOTE=1`. Remote mode still rejects an invalid value at startup.

- Compose now forwards `NEMA_WEB_ORIGIN` from `.env` into the hub container, so a LAN web origin set there takes effect; when unset, the loopback list built from `NEMA_WEB_PORT` is unchanged.

- The remote hub guides and READMEs no longer suggest `0.0.0.0` for `NEMA_WEB_BIND`: the setup guard rejects it, so the documented value could never start via setup/up. Set a specific LAN address instead.
- The remote hub guides now state the Docker `"userland-proxy": false` prerequisite (and the RootlessKit below v3.0 caveat) before the LAN publishing steps.
- In the remote form, the web login page must be served over HTTPS too (the same TLS-terminating reverse proxy that fronts the hub can serve it); `http://localhost` stays the development exception.
- The image checks' default-origin assertions no longer inherit a developer's `NEMA_WEB_ORIGIN` / `NEMA_WEB_PORT` or repo `.env`, so they measure the Compose defaults; the LAN pass-through case is unchanged.

- The remote hub guides and READMEs now state that the web page and the hub must be on the same site: the session cookie is `SameSite=Lax`, so cross-site deployments are not supported. With the hub at `127.0.0.1:4400`, open the web at `127.0.0.1:3000`; `localhost:3000` cannot sign in to that hub, because `localhost` and `127.0.0.1` are different sites.

- A queued task behind fifty tasks its daemon cannot run is now reached instead of waiting forever while every dispatch re-checked the same first batch.
- When a workspace's repositories are split across daemons, the waiting line names what the best-placed daemon is still missing instead of showing nothing.
- The waiting line now refreshes when a daemon's held repositories change, and a holdings report that arrives out of order no longer overwrites a newer one.
- Threads, thread replies and message edits now show why a task is waiting right away, like a plain message send.
- A task sent back to the queue shows its waiting line again instead of a stuck working indicator, and a task that fails before running clears its waiting line.

- A daemon reporting new held repositories no longer re-runs the whole task dispatch once per waiting task while refreshing the waiting lines.
- Stamping a release now raises the oldest CLI version the hub accepts to that release, so the version-skew check keeps refusing an out-of-date daemon.

- A broadcast call to all connected daemons now resolves with the first answer instead of waiting for every daemon, so one silent daemon no longer delays the result.
- Unbinding a repository now asks every connected daemon to forget it, so its snapshot is removed from whichever daemon indexed it.

- Remote hub docs: the login account is the `usr_…` `userId` returned by `POST /api/auth/bootstrap` or `POST /api/auth/invites/accept`, and invites can only be accepted through that API for now (the web has no invite page). The guide also states that a task in a shared workspace runs on one eligible member's daemon and uses that daemon's local model account, so one member's message can consume another member's model quota.

- Clear sent mention chips from the composer after a successful send while keeping mentions added during the send.

- Graphify availability and interruption messages in the app now follow the selected UI language.

- Restore standard editing shortcuts in the macOS desktop app and add right-click editing actions for selected text and editable fields.

### Security

- Remote hub (`NEMA_HUB_REMOTE=1`): the `NEMA_HUB_ALLOWED_HOSTS` allowlist now also guards the `/daemon` WebSocket upgrade, not just HTTP requests. A remote hub refuses the upgrade with 403 when the `Host` is neither loopback nor listed, using the same rule as the HTTP guard. Local installs are unchanged and still accept any `Host` on the daemon socket.

- Remote hub (`NEMA_HUB_REMOTE=1`): host-level routes are now restricted to the hub administrator. These are optional components, the agent CLI list, extensions and MCP servers (including their secrets), the host plugin catalog, the folder picker and daemon status. Other signed-in accounts get 403. The read-only attachment capability lookup stays open to signed-in accounts. Workspace plugin settings keep their owner check, and local installs are unchanged.

## [0.3.2] - 2026-11-24

### Changed

- 开发与运行基线升级到 Node.js 24：仓库的 engines 下限、CI 与发布工作流、Docker 镜像统一改为 Node 24；桌面端内置的 Electron 45 本就运行 Node 24.22.1，不受影响。使用 npm 全局安装 CLI 的用户需要 Node.js 24 或更高。

- Desktop: the first launch on a new data directory no longer builds the database from scratch. The installer now ships a schema-only database seed, generated for each target from that release's own migrations, which the app unpacks into `~/.nema/desktop/db` only when that directory does not exist yet; the app still checks migrations on open. An existing database is never read or replaced, and if the seed cannot be unpacked the app removes the partial copy and creates the database as before.

- 代码图谱组件的内置 Python 从 3.11.18 换线到 3.14.10（graphifyy 仍为 0.9.95，组件包版本不变）。升级到这个版本后，之前安装的图谱组件会因锁不匹配被停用，图谱功能会提示你在设置页或用 `nema components install graphify` 重新安装一次；工作区里已生成的图谱文件不受影响。

## [0.3.1] - 2026-11-21

### Changed

- Web: the entry detail subtree (entry detail, work package detail, history and why tabs) and the floating thread window layer now load on demand when first opened instead of shipping in the room's first-load JavaScript; a failed panel load shows the existing error presentation, and thread window opens requested while the layer loads are queued and delivered once it is ready.

- Graphify is no longer bundled with the desktop app: it downloads on first use of a graph feature after a size confirmation, verified against the shipped lock, with offline component packs (`nema components pack` / `import`) for air-gapped setups, and npm and Compose host daemons on Windows x64, macOS arm64, and glibc Linux x64/arm64 can now install it the same way. An installed component that stops running can be reinstalled as a repair from Settings → Components (Reinstall) or with `nema components install graphify --force`; a repair that fails, is cancelled, or cannot download (offline mode) is reported as such, never as a successful reinstall, and importing a component pack also repairs an installed copy of the same version (the offline repair path).

### Fixed

- Fixed Graphify component installation on Linux hosts: the archive extractor no longer mistakes a case-differing symlink target in the pinned CPython archive for a symlink chain.

## [0.3.0] - 2026-11-18

### Added

- Claude Code tasks can use the daemon's HTTP(S) proxy settings with `nema config set proxyEnv forward`; API-connection failures are now reported as such.

- Messages now record which local user wrote them, and each workspace keeps an audited member list; nothing changes for a single user, older messages are not backfilled, a display name can be set in App settings, and there is still no multi-user login.

- Knowledge entries can carry tags: filter the panel by a tag, pick a tag in @ to mention its active entries, and see tags on share pages.

- Hub and web images are published for linux/arm64 as well as linux/amd64.

### Changed

- Knowledge entry rewrites now preserve unknown frontmatter fields, so hubs with this change no longer drop fields written by newer hubs that they do not know.

- A connected MCP server that announces `notifications/tools/list_changed` now has its tool list fetched again, so the extensions list shows tools it added or removed without a restart; the tools are still only shown, not given to agents.

- @ mentions can now browse targets beyond the first 500 candidates in bounded pages of knowledge entries, sent files, and topics.

## [0.2.6] - 2026-11-16

### Added

- A workspace can issue read-only knowledge share links. Visitors can read knowledge entries only; they cannot see chat, tasks, attachments or settings, and a revoked link stops working on the next request. By default shares open only on this machine's loopback address.

### Changed

- Public knowledge-share projections distinguish a user-accepted implementation from one whose commits were only checked, exposing implementationAccepted and implementationInferred plus the inferred flag on work-package tasks.

- On Windows, private-file checks during desktop startup share one PowerShell process per app process. A file that is no longer private is still rejected. Startup timing has no recorded before-and-after measurement, and packaged Windows x64 and macOS arm64 startup remains unmeasured.

### Fixed

- Public knowledge shares show status, provenance, implementation acceptance and inferred tasks; when the hub cannot be reached the share page answers HTTP 503 instead of a success page. Source development opts into socket-peer checks explicitly; production stays fail-closed.

- Public share pages load their static bundles through the local gateway without a session, while private routes and brand resources still require one and peer checks still apply.

- A share creation or revocation is no longer undone when an earlier list request finishes late; a sharing-disabled answer persists in the settings list, and links are identified by creation time and short ID.

- Turning knowledge sharing off no longer restarts the local core on every desktop window reopen; a reused core restarts only when its recorded sharing state differs from the current switch.

## [0.2.5] - 2026-11-11

### Changed

- The `@` menu still finds a knowledge entry, a topic, or an already-sent file when it sits past the old candidate pool, because a non-empty query is filtered in SQL. A missing file is skipped. When the attachment check has not finished, the menu does not call that no match. The menu has not been clicked in a real browser; only component tests cover it. The candidate SQL has been run on PGlite and on PostgreSQL 16. Windows x64 and macOS arm64 packaged cold starts, warm starts, and overwrite upgrades have not been accepted on those machines. Real-account acceptance for #131 has not been done either.

## [0.2.4] - 2026-11-10

### Changed

- The desktop app shows a startup window before its local core is ready, and that window shows the phase the core reports. A failed start leaves the error in the window. The local web server starts while the database is opening. The next launch opens the workspace this machine last used, and the room list shows a skeleton until the list returns. Settings and the plugins panel load when they are opened. While the core is starting, private-file checks no longer run on every poll. Windows x64 and macOS arm64 packaged cold starts, warm starts, and overwrite upgrades have not been accepted on those machines. Real-account acceptance for #131 has not been done either.

## [0.2.3] - 2026-11-03

### Added

- The Plugins page and the `/` menu say when a skill is missing something under a runtime, or when its name does not match its folder. The Installed section counts rows that cannot be used and can filter to them.
- Saving an edit that drops mentions shows how many were removed, without blocking the save.

### Changed

- The desktop payload no longer ships a second Node under `runtime/<target>/node/`. The app, CLI launcher, and browser launcher run Electron's Node with `ELECTRON_RUN_AS_NODE=1`. The Node MIT notice stays at `runtime/licenses/node`. A core started that way rewrites report hooks that still point at the removed Node path.

### Fixed

- Stopping a stdio MCP server now closes its input first and lets it exit on its own, and only then sends SIGTERM and finally SIGKILL, following the shutdown order in the MCP specification. A stop still takes about two seconds at most.

- A legacy credential file whose removal gave up during the first account migration is now removed by a later account settings change, once an account holds the same credential. Before, that copy stayed on disk for good.

## [0.2.2] - 2026-11-01

### Added

- One provider can have several accounts on the same machine, each with its own credentials, endpoint and default model. The settings page creates, renames, enables, disables and deletes accounts and stores credentials per account; the composer, a thread and a workspace each have an account picker, and the choice is recorded with the task and its binding. With a single account the interface is the same as in 0.2.0.
- The daemon runs a task with the account you chose, and the reply shows which account and model ran it and why that account was picked (message over thread over workspace over the default account). A named account that does not exist or has no credentials fails the task before any request is sent and says which one. A named account still runs when it is disabled: disabling only removes it from default selection. When the account settings file exists but cannot be read (corrupt, permissions too open, or a symlink) the task fails with the reason instead of falling back to the default account or the old single credential. An older daemon does not understand the account fields, so a task that names an account fails there and asks you to upgrade instead of silently using the default account.
- Account settings have an "automatic routing" switch, off by default. While it is off there is no "Auto" choice, and a task that asks for automatic routing fails saying the switch is off instead of quietly using the default account. When it is on you can choose "Auto" on a workspace, a thread or a single message: when the task starts Nema picks an account by your order, cost tier and declared capabilities, and moves to the next one when the preferred account is rate-limited or out of quota. A switch is written into the task progress (from which account to which) and the reply records the account actually used, along with the accounts tried and why they failed. Authentication failures, content-policy refusals, malformed requests and a run that has already produced output never switch accounts, and after a switch the previous attempt's reasoning is not sent to the model. For a task carrying images or PDFs, an account is an automatic candidate only when its model or account settings declare support for that kind or, when they say nothing, its adapter is known to pass that kind on (Claude Code is not, for PDFs); otherwise the task fails rather than run on an account that may not support it.

### Fixed

- `release-promote` no longer stops on the npm registry's provenance index lagging behind a package it just published. v0.2.1's first promotion failed this way: the version was readable and `npm latest` had already moved, but `/npm/v1/attestations` still answered 404, `release:verify` called that missing, and the run stopped leaving the two GHCR `latest` tags and the GitHub Release behind a rerun. The visibility wait now covers provenance as a third item after the package and its dist-tag, inside the same two-minute budget, so both the candidate preflight and the final verify see a settled answer instead of a timing race. A 404 there is only waited on while something shows the attestation exists — the registry's own version document already declares `dist.attestations`, or the version was published within the last five minutes — so a version that really has no provenance is still reported as having none, at once, instead of spending the budget and then being downgraded to "unknown". When the budget runs out the run record now says which of the two it is: "provenance declared but not served" (waitable, rerun when the index catches up) or "no provenance" (definite, needs a new tag). `npm run release:verify` on its own is unchanged and still treats a missing attestation as missing.

- Dropdowns in a floating thread window no longer close as soon as they open. Clicking an input, a dropdown or a button no longer makes the window take focus away, and the account picker in the thread title bar is no longer covered by the drag layer.

## [0.2.1] - 2026-11-01

### Changed

- Release preparation is safe to interrupt and cannot run twice at once. `npm run release:cut` and `npm run release:stamp` now share one repository-root lock (`.nema-release.lock`): a second run of either exits non-zero and names the process holding it, so one version can no longer produce two changelog sections or delete a shared fragment twice. Before writing `CHANGELOG.md`, `release:cut` records what it will delete in `.nema-release-cut.json`, so a cut interrupted after the write is finished by rerunning the same command: it deletes the remaining fragments and removes the journal instead of refusing with "already has a section", writes nothing twice, and keeps any fragment edited after the interruption for the next release. Every cut is recorded, including one that consumes no fragments, so a cut interrupted after its write is recoverable in that case too. The record is replaced atomically, so an interrupted run cannot leave a half-written journal that blocks recovery or destroy the record of an earlier run.

### Fixed

- Account credential files are now only trusted when they are private *and* owned by the user running Nema: a file another user happens to leave at mode 0600 no longer counts as a credential, and a symlink anywhere from `~/.nema` itself down to an account's directory is refused for reading, writing and deleting rather than followed. A key or token file that is empty, holds more than one line or contains control characters now shows as unusable instead of connected, and a saved Codex (compat) login that Nema cannot read shows as unusable instead of missing.
- Opening an account's settings no longer rewrites `~/.nema/accounts.json`: the default account's projection from `config.json` is computed in memory and only saved when you actually change an account, so a machine that never edits accounts keeps exactly the files it had. Moving the old single key into an account is now a copy-then-delete that finishes on the next attempt if it is interrupted, and two Nema processes editing accounts can no longer drop each other's account.
- A name pasted into the account form that looks like a key is rejected without Nema repeating it back in the error, so a pasted credential cannot end up in a message you copy or a log line.
- In compat mode `~/.codex/auth.json` is refused unless it is mode 0600 and owned by the user running Nema; Nema reports it as "凭证文件不可用（权限/符号链接/损坏）", and `chmod 600 ~/.codex/auth.json` (or running `codex login` again) is what fixes it. This matters because Codex CLI only applies 0600 when it *creates* that file, so one left at 0644 stays world-readable through every rewrite.
- An account's `createdAt` now accepts an ISO 8601 timestamp with a numeric offset such as `2026-10-31T09:00:00+09:00`, not only one ending in `Z`: a hand-edited or tool-written `~/.nema/accounts.json` no longer reads as corrupt, which had made every account disappear from the app while the data was still on disk.

- `release-promote` no longer gives up when the npm registry has not indexed a just-published version yet. After the publish run reports success it re-reads the exact version and the expected `latest` (or prerelease `next`) dist-tag for up to two minutes, then continues the promotion, so a maintainer no longer has to re-run the job because of registry lag (v0.2.0's first promote attempt failed that way and a rerun succeeded). A tarball with another integrity, a 401/403, or an answer that cannot be interpreted still stops immediately. When the budget runs out the run still exits non-zero without moving any later pointer, and its summary says whether the registry confirmed the version is not there, whether the version is there but its channel pointer never moved, or whether that could not be determined.

## [0.2.0] - 2026-10-31

### Added

- Chat messages and thread replies can carry images (PNG, JPEG, WebP, GIF), PDFs and UTF-8 text files: paste them, drop them on the composer, or pick them with the Attach button. Files are previewed and removable before sending, a message may hold only attachments, and the composer says before sending when it is not confirmed that the current adapter passes a type to the model. Sent attachments appear in the message as thumbnails or file cards you can download. Deleting one removes its content from Nema and leaves a tombstone with the name, type, size, sha256 and deletion time; what an agent or model already received cannot be taken back. If removing a deleted attachment's file fails, the deletion still stands: open chats switch to the tombstone at once, the delete reports the failure, and the hourly cleanup removes the file later. Images and PDFs are sent in the provider's own native form, unconverted, with every Codex direct login (ChatGPT, Codex login compatibility, any BYOK endpoint); PDFs are refused before the run on Claude Code, where it is not confirmed that they reach the model. When the provider or model rejects an image or PDF, the task fails saying so, with the provider's own message; nothing is retried, converted or turned into text. Some compatible servers may drop a file block silently instead, and some providers parse PDFs on their side at a cost (OpenRouter's default OCR, for example); the user guide's attachments section describes both and links OpenRouter's pricing. Third-party PDF parsing can be added by installing an MCP server or Skills.

- The `@` mention menu in the chat composer can suggest a workspace's knowledge entries, files already sent with earlier messages, and topics as you type; a new hub route (`GET /api/workspaces/:id/mention-context`) answers those suggestions, naming only ids and names and never file contents.

- Chat messages can `@`-mention workspace context: a knowledge entry (`[D-12]`), a file already sent with an earlier message (`` `附件：截图 1.png` ``), or a topic (`[话题：标题]`). Mentioned entries arrive in the agent's prompt with their body (4 KiB each, 16 KiB in total; anything over that is named by id for the agent to read), a mentioned file is delivered with the task like the message's own attachments (still at most 8 files and 32 MB per task), and a topic contributes its title and a shortened anchor. A mention is the user's pointer, not a decision: it never changes an entry, and nothing is retried or converted. A message may mention at most 20 things, and each mention must be this workspace's; a mention whose text was edited out of the message is dropped on edit. In the composer, typing `@` opens one menu with those three groups (entries, files you already sent, topics), writes the readable text into the message, and shows a chip above the box that removes both when clicked; an entry id typed exactly (`@D-12`) comes first, and the composer refuses a 21st mention instead of failing the send.

- A report's chat message now keeps two more hub observations beside the git check, each replaced on its own: the commits' author and committer as read from git (commit metadata only; it never allows or refuses anything), and, when the report names a `pr`, one read of that pull request's head and one page of its check runs through the workspace's GitHub plugin. The read happens only when the GitHub plugin is on, `gh` is installed and logged in, and the report's repo has a GitHub remote; otherwise the report is still accepted and the observation says why it was not read. A failed read never reuses the previous read's head or check runs, the previous read is kept as history, and check runs never change the git check or any verified state.

- `nema report --progress in_progress` reports unfinished work without `--json`; `--commits` may then be left out. The report skill now says so, and the room's report instructions describe `verified` as a commit check, not a test pass or the user's acceptance.

- A coding agent can report work that is still in progress: `nema report` accepts `progress: "in_progress"` (still through `--json`), with no commits if none exist yet. Such a report stays in chat with its own git check, but it is not applied to a work package task and starts no organizing task, even after its commits reach main; with no commits the check is skipped and the chat says so instead of "Checking…". Reports may also carry the agent's own claims (`branch`, `pr`, `headSha`, `ci`, `verified`, `notVerified`, `blockers`), which are stored as sent. Completed reports still need at least one commit and work as before.

- The Plugins page lists skill folders found in `~/.claude/skills`, `~/.codex/skills`, and `~/.agents/skills` under Found on this computer. Attach records one in place as an external extension. Nema copies nothing, and any other folder can be attached the same way. Built-in rows gain Repair (Check again once working), which re-checks graphify's packaged runtime or whether the GitHub CLI is installed and signed in, and keeps the result instead of the shipped default.

- Ask in chat to install a skill: the Agent calls `offer_skill_install`, which pins the source like the Plugins page preview and puts a card under the reply with the skill's description, repository, commit, license, and target folder. Nothing is installed until you press Install on the card, which uses the same install service as the Plugins page and shows the same progress and cancel button. Only tasks started by your own message can offer an install. The four READMEs, the three guides, and the technical reference describe the flow.

- MCP servers (stdio or HTTP) can be added, edited, started, stopped, and removed. Use the hub's `/api/extensions/…/mcp` routes, or the new `nema mcp add | edit | start | stop | status | list | secret set | secret clear` commands. Bare `nema mcp` is still the Room MCP server that Codex and Claude Code start.
- Credentials live in private files under `~/.nema/secrets/mcp/<id>/`, or come from the daemon's environment. Config files, the extension record, and every hub reply keep only references to them. A secret can be written but never read back. `nema mcp secret set` writes the file on this computer directly from stdin, keeping the line exactly as typed, and checks the config again after reading it.
- Changing a server's command, arguments, working directory, or URL clears its stored credentials. Setting or clearing a credential restarts a running server with the new value. Disabling or removing a server stops it first.
- A stdio server gets exactly its configured environment plus `PATH` and a private `HOME` (also `USERPROFILE` on Windows). Stopping it also ends its process group. On Windows, stdio servers run only under the desktop app's owned-process scope.
- `nema mcp add` and a save with `"create": true` refuse an id that already exists, so two adds racing for one id never replace each other.
- `nema mcp start` exits non-zero when the server does not connect. A stop also cancels a start still waiting its turn, and `status` or `stop` for an id that is not an MCP server is an error.
- A credential-named switch such as `--api-key` counts as taking a value unless the next argument is a long option (`--…`), so `--api-key -value` is refused like `--api-key value`.
- HTTP servers do not follow redirects, and a 401 or 403 shows as "needs login".
- The daemon stops every MCP server when it shuts down and starts none on its own. At start-up it marks a server whose config file is missing or changed as damaged and deletes credentials left behind by a server that no longer exists or that its saved config no longer names.
- On the desktop app, the hub API accepts only the app's own requests, so use the Plugins page there; `nema mcp secret set|clear --desktop` writes the desktop app's credentials directly.
- MCP tools are not offered to the Agent in this release.

- The Plugins page can add an MCP server (Add an MCP server… under Discover & install, stdio or HTTP) and edit it. Each MCP server's row shows its connection, Start or Stop, Edit, the last error, the server's name and version and the tools it lists. Credential slots are written as `NAME=secret:REF` or `NAME=env:VAR`; each `secret:` reference gets a write-only box that shows only Set or Not set, with Save and Clear, and never shows a stored value. MCP tools are still not offered to the Agent.
- While a server is starting its row says Connecting and Stop cancels the attempt; every MCP row checks its status every few seconds and shows the answer of each Start, Stop and credential change at once, so a server that exits, or is started from another tab or the CLI, shows without a reload. Values, header values and arguments are saved exactly as typed.
- Editing a server that another tab or the CLI removed meanwhile fails instead of bringing it back (`create: false` on save, a 404 when it is gone), and a relative working directory is refused when saving rather than at Start.
- A server whose config was cut off mid-save or changed outside Nema shows as damaged after a restart; Edit opens the form under the same id to enter it again, and Uninstall removes it with its credentials.
- New text is in English, Japanese and Chinese.

- The Plugins page now splits Installed from Discover & install, with a type filter (All, Skills, MCP, Plugins) and a search box over name, description, source, and id. A record whose install was cancelled is listed under Discover & install with Retry install. The four READMEs, the three guides, and the technical reference describe the layout, and `docs/superpowers/plans/2026-10-30-extension-page-sections.md` plans the remaining Attach and Repair work.

- Claude Code tasks (Claude Code 2.1.309 or newer) now load the enabled Skills natively. Each task gets its own copy of the Skills and only the Skill and Read tools. Reads outside the task folder are blocked, and Skill shell commands and hooks are turned off.

- codex-direct tasks now see a catalog of the enabled Skills and can load one with the new `read_skill` tool, which reads files only inside the Skill's folder, re-checks each read, and pages long files.

- Start a message with `/name` to put that Skill's instructions into the task, with the rest of the message as its arguments. The `/` menu lists the workspace's Skills under the built-in commands when `/` starts the message. Built-in commands keep their names; a Skill with the same name is called as `/skill:name`, and `/skill:name` works for every Skill.

- A bound repository's committed `.agents/skills` and `.claude/skills` can be given to agents. Turn on "Trust this repository's Skills" for that repository under Code & plugins; it is off by default and asks before turning on. Skills are read from the latest main-branch commit, and a name that clashes with your own Skills or another repository's gets the repository prefix.

- A thread now remembers which Skills its tasks loaded and preloads them, up to 32 KB, into the thread's next task. Skills that have since been turned off or removed are skipped. The hub stores only Skill ids, versions and times.

### Changed

- Public Compose installs now fetch `docker-compose.yml` from `releases/latest/download/`, the fixed-name asset each release from `v0.1.6` on carries, instead of a file on a version tag. The four READMEs, the three guides, and the three site pages give the same no-clone steps: fetch with `curl -fsSL`, check that both image pins print the same version, lock it in `.env` as `NEMA_IMAGE_TAG` (an existing lock, read as its last assignment the way Compose does, is kept and its versioned asset fetched instead), start with that version passed explicitly and `--wait`, install the daemon at that version, and run `nema daemon`.

- A requirement the user accepted (`confirmedBy: "user"`) is no longer replaced by an agent, a report recheck or a finished work package: the room refuses an agent rewrite of it (repeating it unchanged is not a rewrite), and the check runs under the knowledge repo's lock so an acceptance that lands mid-write is kept. When a report the acceptance cites changes its git check, the requirement gets an `acceptanceReview` mark instead; the acceptance stays. A finished work package now marks its requirements as commits-checked only when every task has a passing report of its own (not a user confirmation or an inference), with one `reportEvidence` group per report, and agents may cite such groups to verify a requirement built from several reports.

- The user can now confirm a requirement whose commits were checked (`verified`) but that no user has accepted yet, and accept again after a linked check changed; the confirm button keeps refusing an implementation the user already accepted. The room also refuses `reportEvidence` that cites a report from another workspace or commits that report does not list.

- The requirement tag no longer says "Verified" for a git check. A requirement you accepted shows "Accepted". One whose cited reports all passed their commit check shows "Commits checked", next to the commits that this covers. If any cited report's check did not pass, no tag is shown. You can accept a commits-checked requirement. When the check of a report you relied on changes, the requirement asks for review and the button reads "Still accept". A work package task you confirmed reads "Task marked done by you". Coding agent reports in chat are split into the agent's claim (its own words; the agent name is not an authenticated identity) and the hub's check: the git lines, commit authors and the GitHub read. Failed check runs are marked in red, and no conclusion that tests passed is drawn. A report that names an entry this workspace does not have says so in a quiet note.

- A new release's GitHub Release and the `latest` tags of both GHCR images now move only after the npm package and both images verify for that version, in one maintainer-run promote step. npm is published first in that step, so for the few minutes until it finishes (or, if it stops, until it is re-run) npm `latest` already serves the new version while `releases/latest/download/docker-compose.yml` and GHCR `latest` still serve the previous release. Until promote runs at all, every public install entry keeps the previous release, so a tag push alone never exposes a half-published version. This applies from the next release.

- A Skill from a trusted repository is inserted in the composer as `/skill:<repository>:<name>` (and `/skill:name` for one whose name a built-in command takes), matching the documented form; `/<repository>:<name>` still works.

- **Upgrading to 0.2.0 has to be asked for.** A dependency on `^0.1.x` never resolves to `0.2.0`, so `npm update` and a plain reinstall of an existing setup leave you on 0.1.x. Install the daemon explicitly with `npm i -g @nema-project/nema@0.2.0`. For Compose, set `NEMA_IMAGE_TAG=0.2.0` in `.env` and fetch that release's `docker-compose.yml` (`releases/download/v0.2.0/docker-compose.yml`) instead of the `latest` asset; the hub, web and daemon must all be the same version. Nothing upgrades on its own, and the previous version keeps working until you switch.

### Fixed

- When a provider rejects an attachment, Nema now names only the file the provider pointed at, says so when the provider did not say which of several files it rejected, recognises rejections reported inside the response stream, and no longer mistakes an unknown model whose name contains "vision" or "image" for a rejected file. A request carrying an image or PDF is no longer retried automatically after a server error or a dropped connection, so the provider does not process (and bill) the same file twice.

- `nema auth status` with `authMode=byok` no longer says "尚未登录直连模式" and points to `nema auth login`. It shows the mode, the adapter, the base URL (marked when it is the default), the model, and whether the API key is saved, missing or unusable; the key itself is never printed. It exits 0 only when the adapter is `codex-direct` and a usable key and a model are both set; under `claude-code` it says the BYOK settings are not used.

- BYOK now reads the model list that OpenAI and OpenAI-compatible servers (OpenRouter, vLLM, Ollama and others) actually return, `{ data: [{ id }] }`. Before, `nema auth probe` failed with "模型列表响应缺少 models 数组" and the model picker in the desktop settings stayed empty, so a BYOK model could not be chosen there.

- The `docker-compose.yml` attached to a release no longer starts with the repository template's "not an installable version" header. Its header names the pinned version, the `NEMA_IMAGE_TAG` value to lock, and the matching daemon command. This applies from the next release; the v0.1.6 asset keeps the old header, and its pins are correct.

- Editing a chat message through `PATCH /api/workspaces/:id/messages/:messageId` can now clear its text while the message still has an attachment whose file is available; before, the route refused empty text. An edit that would leave no text and no available attachment (none, only deleted ones, or only ones whose file is missing) is still refused with 400, sending a message is unchanged, and an edit body now accepts only `content`.

- `nema daemon` now stops on Ctrl-C, SIGTERM or SIGHUP by closing first, so its stdio MCP servers (and running tasks) are stopped instead of outliving it. A second signal exits at once; a close that takes longer than 15 seconds is cut off.
- A daemon that was killed without closing no longer leaves stdio MCP servers running for good. Each running server's process is recorded in `<nema home>/run/mcp/<id>/server.json`; the next daemon stops any recorded server whose daemon is gone and that is still the same process (pid and start time match), or whose leader exited but left its group running, with its whole process group, before any MCP server starts, and its row on the Plugins page says "stopped a copy left running by the previous daemon; start it again". A record is only removed once its group is stopped; if the check itself fails, MCP starts are refused until the daemon is restarted. Nothing is restarted on its own.
- A stdio server that exits on its own no longer leaves the rest of its process group behind, even when a descendant still holds its output open.

- Skills now follow the Agent Skills naming rule (lowercase letters, digits and single hyphens, up to 64 characters), so a Skill whose name starts with a digit, such as `3d-print`, can be installed from GitHub or attached from a local folder. A new Skill can no longer use a doubled or trailing hyphen. Records saved under the earlier rule stay listed and can still be switched on or off and removed. MCP server ids keep their earlier rule.

- Work-package markers such as `[W-3]` in work-package specs and plans are now clickable links that open the entry, like `[D-12]` and the other entry kinds already were.

## [0.1.6] - 2026-10-30

### Added

- **App settings** opens from the sidebar and covers the conversation. It has Model, Plugins, General, and About. Model settings and the plugins list move there. Version, **Check for updates**, and **Check for updates automatically** move to About, and a newer release stays a link to its release page. The update banner above the conversation stays. The sidebar keeps the daemon status, night mode, and the language switch. **Settings** in the header still edits the current workspace.
- The desktop app can open at login from **App settings → General**. A browser or Compose session still shows that control and says it cannot change it.

- The Plugins page has an "Install a skill" section: paste a GitHub repository, a folder or `SKILL.md` link, or a skills.sh page, preview the pinned commit, license, and each skill's target folder or the reason it cannot be installed, then install one skill with progress and a cancel button. A failed install shows its reason and a retry button on its row. `README.md`, `README.en.md`, `README.zh.md`, `README.ja.md`, and the three guides describe the flow.

- The Plugins page can now remove an extension Nema installed, deleting its own directory and index record, and take an external extension off the list while leaving the files outside Nema untouched; a bundled extension still only has the on/off switch. `README.md` and `README.en.md` describe the same three outcomes on the Plugins page.

- Skills can be installed from a previewed GitHub or skills.sh source through the hub: `POST /api/extensions/install` installs one folder at the pinned commit, checks every file against its Git blob hash and the size, count, and file-name limits, and activates it atomically with its provenance. Installs report progress, can be cancelled and retried, and an install cut off by a daemon restart is marked failed and cleaned up on the next start.

- The hub can preview a skill source before anything is installed: `POST /api/extensions/resolve` accepts a public GitHub repository, a `tree`/`blob` link into one, or a skills.sh page, pins it to a 40-character commit, and lists each `SKILL.md` at that commit with its name, description, Git blob digest, license, and target folder. A managed record from GitHub must now carry that commit as its revision.

- Extensions can be turned on and off from the Plugins page without uninstalling them; a built-in extension keeps its shipped definition and only its on/off choice is stored.
- A disabled extension's functions are no longer offered to the agent, and calling one is refused; the Plugins page keeps the state you chose even while the daemon is offline.

- Public installs resolve one released version, verify the compose file, both images, and the npm package exist, and lock that version into `.env` with `docker-compose.yml` written as a pair.

### Changed

- Markdown under `scripts/desktop/` and `scripts/images/` starts neither the desktop or image pull-request workflows nor the macOS/Windows platform checks. Code and scripts there still do. `AGENTS.md` and `CLAUDE.md` use the documentation CI lane.
- Release preparation stamps the cli, desktop, and local package versions, and their `package-lock.json` records, with `npm run release:stamp -- <version>`. The stamp refuses before writing when those records do not already match. `npm run release:cut -- <version>` merges `changelog.d/<slug>.<category>.md` fragments into `[Unreleased]` (existing entries ahead of a category's fragments, fragments in filename order), moves `[Unreleased]` into a section dated the local cut day, and deletes each consumed fragment only after that write succeeds. Neither command commits, tags, or publishes. That date stays the cut day when the tag is created later.

- Markdown-only changes take the documentation CI lane wherever the file lives, except the handful of Markdown files a package ships or a process reads at runtime; a Markdown-only pull request no longer runs the application suite.

### Fixed

- Control ports moved out of the default ephemeral range, and a descriptor left by the previous port formula is still accepted.

## [0.1.5] - 2026-10-28

### Added

- Source snapshots and `sourceRefs` preserve external evidence without turning excerpts into chat messages. Hub imports validate hashes and reuse source IDs after interrupted indexing; startup reconciles import receipts and confirmation events. This adds the protocol foundation; external service connectors are not included. Final CX-03 acceptance remains pending in `ROADMAP.md`; automated checks do not establish final acceptance.
- UI edits and confirmations record independent evidence events with Git provenance. Knowledge reads report source freshness, references needing review, and unconfirmed snapshots without rewriting decisions.

### Fixed

- Pull-request CI classifies the tested merge commit against its base, so documentation-only branches behind main no longer pick up main-only application changes.
- The knowledge-store concurrency regression test yields between reads and uses bounded Windows-specific repetitions and timeout, preserving its integrity assertions without changing production behavior.
- Hub and web images now build on `node:22-trixie-slim` (Debian 13) instead of `node:22-slim` (Debian 12, whose regular security support has ended). Patch-level dependency updates: Next.js 16.4.3, Hono 4.13.14, and PGlite 0.5.12. Electron moves from 45.0.0 to 45.1.0 — a feature and Chromium step rather than a patch, so it needs a desktop smoke pass before release.
- The web build loads Inter (variable, weights 400–700) and JetBrains Mono (weight 500) from WOFF2 files in the repository. `next build` no longer downloads those faces from Google Fonts, so an unreachable fonts host cannot fail the image build. The web image ships the matching OFL texts at `/app/licenses/fonts/inter/OFL.txt` and `/app/licenses/fonts/jetbrains-mono/OFL.txt`.
- UI confirmation retries recover committed evidence after transient database failures, preserving the original commit and events before a restart.

- Source freshness reads compare the last observed revision with the current imported snapshot, including after interrupted indexing, so reimports update freshness and reference review flags immediately.

### Security

- Desktop staging pins CPython **3.11.18** for the bundled Graphify runtime (was 3.11.17), picking up the October 2026 CPython security fixes, including `ssl` distrust of the compromised eMudhra intermediate CA keys (CVE-2026-115557) and rejection of link-replacement in `tarfile`'s `tar_filter` (CVE-2026-114583).

- Room writes with external references validate those references and require verbatim evidence from the current task's user message for user basis. Agents cannot rewrite imported snapshots, change their basis, or consume UI confirmation events. Main and thread prompts identify source excerpts as untrusted external data. Existing decision and user-message guards remain in force.

### Removed

- The bundled Vue.js brand mark is removed from Archify diagrams. The Vue logo's artwork terms (CC-BY-NC-SA-4.0: non-commercial, share-alike) do not fit this project's distribution, so the mark catalogue now ships 106 marks. Diagrams that referenced the `vue` brand mark need a different mark or none.

## [0.1.4] - 2026-10-28

### Added

- Hub and web images publish to GHCR from tag `v0.1.4` after verification of that commit (`ghcr.io/nema-project/nema-room-hub` and `ghcr.io/nema-project/nema-room-web`, `linux/amd64`). Tag `v0.1.3` does not publish images. arm64 is tracked in issue #50. `npm run up` still builds the images from a source checkout. The compose pin equals the package version (`0.1.4`). The published web image reads `NEMA_HUB_URL` when the container starts (default `http://127.0.0.1:4400`). Compose publishes the hub on `NEMA_HUB_PORT` (default 4400, same port inside the container) and web on `NEMA_WEB_PORT` (default 3000, container port 3000), and sets `NEMA_HUB_URL` to `http://127.0.0.1:$NEMA_HUB_PORT` unless that variable is set. Linux and macOS setup exports `NEMA_UID` and `NEMA_GID` from `id` so any host user can write the data directory. Docker Desktop on Windows does not need that export.
- The CLI and daemon pack as the npm package `@nema-project/nema` (command `nema`, Node.js ≥ 22). `@nema-project/nema@0.1.3` was published on 2026-10-27 from a maintainer account. That was the first publish. Nothing was published under the unscoped name `nema`, so there is no previously published daemon that still prints `npm i -g nema@<version>`. Tag `v0.1.4` is the first publish through the trusted publisher (`npm-publish.yml`); that publisher is configured and this release validates it. Install the running hub's version with `npx @nema-project/nema@<hub version>` or `npm i -g @nema-project/nema@<hub version>`. Source checkouts update with the repository. Compose serves the hub version at `GET /api/version`. The desktop app shows it in the sidebar and at `GET /_nema/version`. A mismatch prints `run: npm i -g @nema-project/nema@<version>` and does not reconnect. `nema daemon` still defaults to `http://127.0.0.1:4400` and the shared `daemon-token` file. See `scripts/npm/RELEASE.md`.
- The desktop app shows its version in the macOS app menu, the tray menu on macOS and Windows, and the sidebar. A 7-character build commit is included when `runtime-manifest.json` or `build-metadata.json` has one.
- After startup, and about once a day, the desktop app checks GitHub for a newer stable release. A tray item and an in-app banner link to that release page. Download and install stay manual. Turn the check off with **Check for updates automatically** in the sidebar (`updateCheck.enabled`). Failures stay silent. Prerelease and draft releases are not offered.
- Windows releases include a portable ZIP next to the NSIS installer. The ZIP is a separate download of the unpacked app, with `Nema.exe` at the top and its own checksum. It does not contain the installer, and the installer does not contain the ZIP. The installer still adds shortcuts, uninstall, and overwrite upgrades. The ZIP is unzip-and-run, with no shortcuts or uninstaller. Both use `~/.nema/desktop`.

### Changed

- The landing page still links desktop downloads to the latest GitHub release. It names the Windows portable ZIP beside the installer, shows the unversioned `npm i -g @nema-project/nema` (command `nema`), and names the linux/amd64 hub and web image pins. `docker-compose.yml` is fetched from tag `v0.1.4`, not from the release assets. English, Chinese, and Japanese pages match. `site/en/` still redirects to the English page.
- The PR `CI gate` still skips heavy checks for documentation changes. Other pull requests run the Ubuntu tests and web build, and run macOS/Windows platform checks and npm pack only for the paths that need them. Dockerfile, Compose, and `scripts/images/` changes run image smoke in the image workflow; that smoke is not a required `CI gate` check. A push to `main` runs full verification. Image, npm, and desktop tag workflows still call full `verify.yml`.
- Workspace settings uses the same grouped panels as model settings. Close, delete, and save are bordered buttons in the standard ink color.
- The English, Chinese, and Japanese READMEs, and the landing page, describe Nema Room as a local project-alignment copilot. Delivery is a feedback loop: commit evidence returns to the discussion.
- The READMEs and the landing-page FAQ say the name Nema comes from nemawashi (根回し): understanding before a decision, with disagreements and evidence left visible.

## [0.1.3] - 2026-10-27

### Added

- A disposable desktop data-directory check covers reopen, a pending migration, a failed migration, and backup restore for chats, threads, work packages, and knowledge Git history. On 2026-10-27 that check passed on hosted Windows and macOS runners ([run 40440137400](https://github.com/Nema-Project/nema-room/actions/runs/40440137400), head `ef87a29`). The same day the maintainer reported a manual overwrite install on macOS and on Windows; workspace data remained on both.
- A thread semantic acceptance runner scores the scripted memo, decision, open-thread, conflict, and override checks. Rubric unit tests are not a real-model pass. Missing credentials or a connection failure exit as blocked and do not score the rubric. On 2026-10-27, after the harness amendment, Codex direct and Claude each exited 0 twice on Windows (12/12).

### Security

- Desktop tag publication verifies the exact main-line release commit with the full shared CI suite before packaging; failed or missing verification blocks publication. Manual rehearsals never publish.
- Every PR reports a stable `CI gate`, with lightweight checks for allowed documentation changes. Repository enforcement remains pending post-merge activation.
- Public security issue forms are replaced with private-reporting guidance. The setting was read as disabled earlier on 2026-10-27, then an administrator enabled it at about 11:52 Asia/Tokyo. A read at 11:54 returned `{"enabled":true}`. The report form is [private vulnerability reporting](https://github.com/Nema-Project/nema-room/security/advisories/new). A signed-in non-admin reached that form on 2026-10-27; the test report was closed the same day without publication.

### Fixed

- On macOS, the desktop window uses the system traffic-light controls in the top-left. The custom minimize, maximize, and close buttons stay on Windows and Linux.
- Room API writes of user basis (`stated` or `decided`), and reviving any entry from an inactive status (`superseded`, `dropped`, or `resolved`) to `active`, require the current task's user message. The check runs in the same repository lock as the write. A missing or unrelated citation returns 409 `user_basis_evidence`. Re-entering that lock for the same repository throws instead of deadlocking. An entry deleted between the existence check and the locked write returns 404.
- Knowledge entry updates and rollback replace complete files atomically, preventing concurrent readers from seeing truncated frontmatter.
- The default landing page loads its demo from the site root. English stays at `/`, not `/en/`.

### Changed

- The copilot opens a thread when you ask it to compare options or weigh tradeoffs before a decision. A question-shaped idea, including a request for pros and cons, is not written. Asking to keep something in the discussion does not write knowledge. An undecided comparison does not create a question entry.
- Desktop payloads leave out Node headers, npm, and Corepack, ship one CPython interpreter, drop an unreferenced macOS `libpython3.11.dylib`, keep a single Chromium license notice, strip source maps, and omit cold tree-sitter grammars plus the sharp image toolchain. Packaging prints section sizes and warns when a budget is exceeded. Missing grammars are skipped with a warning.
- The landing page links to the latest GitHub release instead of a fixed version number.
- GitHub release notes lead with that version's changelog. Checksums stay in the attached SHA256SUMS file.

## [0.1.2] - 2026-10-26

### Added

- Binding a repository shows a progress line while its code index runs. When the index finishes, chat says it is ready and code questions can start. Drawing the architecture diagram keeps a progress line and names that work.

### Changed

- The landing page and desktop status now describe the 0.1.1 installers. The app uses Git already installed on the machine.
- Each README shows the room and an opened entry from a sample discussion, in that language.
- The Chinese guide is `README.zh.md` again. `README.md` stays the English default.

## [0.1.1] - 2026-10-26

### Added

- Agent-opened threads, the `/thread` command, independent thread windows, and a sidebar attention badge for unread threads. Users can also withdraw an entry while its provenance remains in history.

### Changed

- Desktop publication accepts Node and the bundled fonts from the license notices shipped with them. Electron's ffmpeg stays LGPL: the Chromium notice must name it, and the library must remain a separate file that can be replaced.
- A Mac app opened from the Finder also finds Git installed by Homebrew or MacPorts.
- Desktop publication treats an MIT package README that contains the license grant as that package's notice. `pg-types` and `pgpass` ship the grant there and no separate license file.

- The agent now acts as a copilot in both main chat and threads. It keeps memo checks and casual chat out of the knowledge base, asks in a thread when a statement conflicts with an active decision, and replaces that decision only after a clear user override. Follow-up answers move into their threads.

### Removed

- The main-chat follow-up answer box. Replies to follow-up questions now happen in their threads.

### Fixed

- A quoted message separates the sender from the excerpt with a colon.
- Binding a repository draws its architecture diagram after the code index finishes. A full extract may run for a few minutes instead of being stopped at one minute.
- Code search reads the index extract writes at `src/graphify-out/graph.json`. It had been looking for that file next to the snapshot root, so a finished index still returned 502.
- The sidebar attention count sits inside the workspace row again, and message search opens from the header icon instead of staying on screen.
- Message actions and the edit controls have space between them. Save and cancel are separate buttons.
- Quote and edit stay hidden until the pointer is on that message.
- The desktop window opens a thread when its row is clicked. The packaged shell had still been refusing every thread window.
- Main-chat messages that do not carry a thread id stay on screen. The search field has space inside its border.
- A desktop thread window loads its page, so the window controls are there and the window can be closed.
- Answering a follow-up closes its answer box. The box stays closed while that reply is in the thread.
- A reply that opens a new question shows that question. An older open question no longer replaces it on the card.
- Clicking a code diagram opens it. The desktop shell had refused every new window, so the title did nothing.
- The model menu says it is loading the provider's list, and stays closed, until that list arrives.
- Creating a workspace lines the confirm and cancel marks up with the name field. They use the same thin stroke icons as the theme control, so the check no longer sits under the underline.
- Claude Code tokens and the report token now get a private ACL on the file itself. Protecting only the parent directory left an elevated Windows process, including GitHub-hosted runners, as the Administrators owner, so the next read rejected the file.
- Desktop staging downloads the Electron binary when it is missing. Electron 45 no longer does that during `npm ci`.
- Desktop tool staging follows a symlink in a parent directory, such as macOS `/var`, and still refuses a symlink at the configured directory itself. Tool copies compare those links against the real directory, so Git's in-tree links stay inside the payload.
- The Windows guardian links `advapi32`. GitHub's Clang needs that library for the private pipe ACL.
- Windows packaged-app smoke extracts the ZIP in an ASCII directory, then copies it into the `東京` proof path. System `tar.exe` cannot enter that path on an English code page.
- Private Windows ACL checks wait 45 seconds. A cold PowerShell on the packaged-app runner exceeded 15 seconds, so the desktop core never started.

### Changed

- Choosing a repository folder previews its remote and detected main branch. The name and branch come from the repository. A name is typed only when that name is already used. Windows opens the Explorer-style folder picker.
- Model settings draws the model, provider, and sign-in groups on the sidebar tint, with the page color between them.
- Model settings choose ChatGPT subscription, Claude subscription, or API key on one level. The Agent runtime control is gone. Stored adapter and auth mode are unchanged.
- Bound repositories are fetched when a task first reads their code, not every five minutes. Graphify is resolved from the packaged `tools/graphify/` path. A missing runtime reports `随包的 Graphify 运行环境缺失` and is not installed from `PATH`.

### Added

- A chat message can quote any earlier message, a user's own message can be edited (the previous text is kept and the agent re-runs), and the workspace can be searched by keyword.
- The latest unanswered follow-up in the chat has an answer box. Sending it is a normal message, which the agent records as the answer.
- Every open follow-up has its own answer box. The message names that question, so an older one is not taken as a reply to the newest.
- Typing `/` in the composer opens a command menu. Every diagram type is its own row, such as `/diagram:sequence`, and the list narrows as you type.
- Desktop staging downloads pinned CPython 3.11.17 and graphifyy 0.9.95 into `tools/graphify/`. The launcher uses a path relative to itself, so a release build does not contain a developer's install path. The app still does not download Graphify on first launch.
- Model settings are separate from the provider. After a provider is saved and connected, its model is chosen from that provider's list. There is no custom model ID field. A saved model that is not in the list stays as it is until a listed model replaces it.

- A CLI launcher in the desktop payload (`Nema CLI.cmd`, `Nema CLI.command`, or `nema-cli`) that runs the bundled CLI, so `report install` works from a packaged app.
- Workspace settings chooses a local Git repository with a folder picker. The dialog opens in the host daemon, which can see the repository path. Cancelling the dialog leaves the path empty.
- Night mode is a borderless sun and moon control at the bottom-left of the sidebar, to the left of the language switch. Switching reveals the theme in a circle from that control, and the choice is remembered in the browser.

- The plugins page reads extension records and shows where an item came from, whether it is installed, and whether it is in use beside the name. A ready install or enabled use is green. A failed install, an external source, or an installed item that is not ready is red. A missing packaged Graphify runtime says it can be repaired from the page.

- GitHub issue templates, a pull request template, and contributing, security, and conduct guides. Issues ask for the OS, Node/Docker versions, how Nema Room is run, and redacted errors. Security reports use a security issue template.

- A Chinese, English, and Japanese terminal setup wizard (`node scripts/setup.mjs`), read-only environment checks, and a portable `npm run up` entry point.
- Windows private credential ACL validation, shell-free npm command-shim handling, native browser launching, process-tree cleanup, and encoded reporting hooks. Platform checks now run on Windows, macOS, and Linux in CI; the full application suite runs on Linux.

- Chinese, English, and Japanese release-facing READMEs with matching setup commands, runtime choices, data handling, and known limitations. Detailed Chinese implementation notes now live in `docs/reference.zh-CN.md`.
- MIT license for Nema Room and matching license metadata for the root and workspace packages. Vendored third-party licenses and notices are retained.

- The sidebar opens a plugins page with each plugin's name, local or external tag, install status, and functions. Workspace settings adds a code section to bind a repository, see whether the last fetch worked, and turn a plugin or its read-only functions on or off. External plugins note that calls leave the machine, and the section states that code the Agent reads is sent to the model provider.
- `nema doctor` reports `graphify 可用：<version>` when `graphify --version` runs, or `随包的 Graphify 运行环境缺失` when the packaged runtime is missing. That line is informational and never fails doctor.
- The daemon checks a bound repo's main branch when a task first reads its code, and when a coding-agent hook asks. The hub sends `repos.sync` (including `lastMainSha`) on welcome and when bindings change. Binding stores the indexed sha as `lastMainSha` without emitting `repo.moved`. A null `lastMainSha` is recorded once and does not emit `repo.moved` or update the index; a later sha updates the graphify index from the changed files (a rename removes the old path; a missing index is rebuilt in full) and emits `repo.moved` even when indexing fails. Each check emits `repo.fetched`. A failed fetch keeps the last sha. A repo without origin follows the local branch. The hub stores `last_main_sha` on `repo.moved`, `last_fetch_at` only on a successful `repo.fetched`, and `last_fetch_error`; settings shows a failure next to the last successful fetch time.
- The daemon executes code plugin calls (`plugin.call`: `code__search`, `code__explain`, `code__path`, `code__read`, `code__changes`). A missing graph snapshot is indexed before a graph query. A graph query value that starts with `-` is refused with `参数不能以 - 开头：<value>`. A missing or ill-typed argument is `<name> 参数无效：<field>`; an unknown name is `未知函数 <name>`. `plugins.status` reports graphify's version, or `随包的 Graphify 运行环境缺失`.
- Room tasks can list and call enabled workspace plugin tools (`GET /room/plugins`, `POST /room/plugins/:name`). A call is checked against the workspace, forwarded to the daemon as `plugin.call`, and recorded in `plugin_calls` once it passes the enabled-function check. Daemon offline or timeout is 503 with `daemon 未连接`, `daemon 已断开`, or `daemon 响应超时`; any other daemon error is 502.
- Workspace plugin settings: `GET /api/plugins` (registry plus daemon install status), `GET /api/workspaces/:id/plugins`, and `PATCH /api/workspaces/:id/plugins/:pluginId`. Local plugins default to enabled, including in a confidential workspace. `task.assign` sends that workspace's enabled plugin tools.

- A workspace can bind a local git repository (`GET/POST /api/workspaces/:id/repos`, `PATCH/DELETE /api/workspaces/:id/repos/:repoId`). Binding asks the daemon to inspect the path and index `origin/<main>` with graphify. The same git common dir returns 409. With no daemon, binding returns 503 `daemon 未连接`. A main branch that is not a single branch name (for example a refspec with `:`) returns 400 `主分支名称无效`. The stored origin URL has any `user:secret@` removed.
- Read-only git helpers can inspect a bound repo, fetch `origin/<main>`, and read that ref. Paths under `~/.nema`, `..` paths, and symlink blobs are refused. Snapshot export does not materialize symlink blobs.
- The web knowledge list marks an inferred basis and a source unconfirmed for more than 90 days; the detail shows basis, times, and quotes, and can confirm the entry. History labels a system author.
- An interrupted task is retried at most 3 times. The fourth interruption fails it and posts a system message.
- The hub can call a connected daemon with `rpc.request` and wait for `rpc.response` while a task is still running. No daemon, a timeout (30s), and a dropped socket reject the call with `daemon 未连接`, `daemon 响应超时`, and `daemon 已断开`.
- The shared plugin registry exposes the local `code` plugin (`graphify`) and its five read-only `code__*` functions. `task.assign` requires `pluginTools`, and the daemon protocol adds `rpc.request`, `rpc.response`, `repo.moved`, and `repo.fetched`.
- `POST /api/workspaces/:id/entries/:eid/confirm` with body `{}` confirms an entry as the user, re-indexes it, and emits `knowledge.changed`. A missing entry returns 404.
- Hub startup commits uncommitted knowledge entry files, including in archived workspaces, as `system` recover commits. Unparseable files, deletions, and non-entry paths are left untouched.
- Knowledge entries persist `basis`, `ingested_at`, `confirmed_at`, and `quotes`. Files written before those keys still load; missing values are null or an empty quote list.
- 支持 Claude Code 适配器：`npx nema config set adapter claude-code`，用 `claude setup-token` 取出 token 后由 `nema auth claude` 从 stdin 写入；不打印 token，失败不退回 Codex。
- 支持 BYOK 按量 API：设置 `authMode=byok`、`model` 和可选的 `byokBaseUrl`（默认 `https://api.openai.com/v1`），再用 `nema auth byok` 从 stdin 写入 key；它不使用订阅额度，遇到 401 也不会刷新 key。
- `authMode=compat` uses the existing Codex login file (`~/.codex/auth.json`) to call the Codex responses endpoint directly. Nema reads that file and does not refresh or rewrite it.
- Workspace names in the sidebar can be archived from a right-click menu, or permanently deleted after a red confirmation.
- A desktop app (Electron) runs Nema Room on one machine without Docker or a database server: an on-disk PGlite database, a single-owner local core, a protected same-origin gateway, bundled Node and Git, a tray that keeps the core running after the window closes, and a custom window title bar. Windows packaging is verified; macOS is not yet, builds are unsigned, and nothing has been published.
- Model settings in the app: choose the Agent runtime, model service and sign-in method, enter an API key or Claude Code token, and start or cancel a login, without a terminal. Credentials are never shown again.
- Creating a workspace shows progress, and a failed or pending draft can be retried or discarded.
- The Agent can run `gh` against GitHub issues, pull requests, labels, workflow runs and Projects through two tools, `github__gh_read` and `github__gh_write`. A fixed command allowlist applies, `--repo` and Project `--owner` must belong to the workspace's bound repositories, and there is no `gh api`, file or editor flag, merge, delete or auth command. Writes are off until the workspace turns on "Let the agent change GitHub" in Code & plugins.
- `exportSnapshot` and `importLegacySnapshot` move an existing workspace database and its knowledge Git history into an empty desktop home. The import validates in a staging directory under the single-owner lease, rebuilds repositories without hooks, remotes or config, drops old run tokens, and can be recovered after an interruption. Credentials are never exported.
- `nema report`, `nema report hook` and `nema wp` find a running desktop app when neither `--hub` nor `NEMA_HUB_URL` is given, and send the report token only after the app proves its identity. The gateway forwards only `POST /report`, `POST /report/hook` and `GET /report/workpackages` with the caller's bearer token.

### Changed

- Claude Code model settings offer the official aliases (`sonnet`, `opus`, `haiku`, `fable`, `best`, `opusplan`). The empty choice is labeled with the account default, Opus 5.5. Saving one starts the next task with `claude --model`.
- Model and reasoning sit at the top of model settings, ahead of the provider and its login.
- Each provider keeps its own login. Choosing a provider switches the one that runs the next task and leaves the other logins in place.

- Codex direct, Claude Code, and `nema mcp` declare the task's plugin functions next to the three Room functions. Claude's `--allowedTools` and the init tool-face check use `mcp__room__<name>` for those functions. There is still one MCP server named `room`, and Claude still launches with `--tools ""`.
- The composer hint no longer announces Markdown support.
- The sidebar connection line shows only whether the nema daemon is online.
- `PUT /api/workspaces/:id/entries/:eid` ignores the client's `basis` and `confirmed`. A decision becomes `decided`; every other kind becomes `stated`; `confirmedAt` refreshes.
- `POST /room/entries` requires `basis` (`stated`, `decided`, or `inferred`). Quote text must be an exact substring of a cited source message. Rewriting an active decision's title, body, or status returns 409 unless `basis` is `stated` or `decided` and a cited message is from the user.
- The Codex CLI adapter is retired. Codex runs only in-process; `authMode=compat` reads the existing Codex login file instead of launching the `codex` command. A saved `adapter` of `codex` or `codex-cli` loads as `codex-direct` with `authMode=compat`.
- Right-click menu labels use a bold weight.
- Delete-workspace confirmation buttons use a bold weight.
- The knowledge panel divider can be dragged. The width is remembered in this browser.
- Dragging the workspace list or the knowledge panel below 160px collapses that column to a rail. Dragging or clicking the rail opens it again.
- While a column divider is dragged, the handle shows a warm gray. The resting lines stay the pale rule.
- Settings shows a small geometric mark beside its label. Each column divider has a square button that collapses and expands that column.
- GitHub access defaults to the signed-in local `gh` command instead of `github-mcp-server` and a saved token. Nema no longer asks for or stores a GitHub token; the old `nema auth github` command and token file still exist but are not read by default.
- The plugins pages no longer show an installed or connected line for GitHub.
- The desktop core registers the user-level `~/.nema/report-token`, so coding-agent hooks installed once keep working with the desktop app.

### Fixed

- Security reports no longer link to GitHub's private advisory form. That page returns 404 while the repository is private; use the security issue template instead.
- The desktop window can load its titlebar mark and favicon. The local gateway now forwards only `/nema-room-mark.svg` and `/icon.png` (including the favicon cache query) to a signed-in session.
- A workspace with enough messages no longer stretches the three-column layout past the window. The message list scrolls, and the composer and sidebar footer stay on screen.
- A main-branch move is recorded only after `repo.moved` is sent. A closed socket, a failed send, or a throw leaves the previous sha so the next tick retries the index update and the message. A tick that is already running is not started again.
- A failure while checking one bound repo no longer skips the other repos in that tick. The failed repo keeps its last sha and is tried again on the next tick.
- `code__changes` with `to` omitted passes the bound main ref as a commit SHA. A bind onto a branch other than origin's HEAD no longer fails with `无效的提交 origin/<branch>`.
- A graphify process that times out, exits on a signal, or reports a null status fails the index instead of returning a sha. Binding surfaces `daemon 未连接`, `daemon 已断开`, and `daemon 响应超时` as 503 with that text, inspect failures as 400 with their Chinese text, and a missing repo as 404 `找不到仓库：…`. Inspect failures typecheck as HTTP 400. Incremental updates can read git blobs again.
- Indexing a bound repo continues when `git fetch` fails, including a repository with no origin. The snapshot is the local branch, or the remote ref already present.
- `readFileAtRef` rejects `.`, `foo/..`, and a pathspec magic string instead of returning a different blob.
- A second click on confirm while the first request is in flight does not write another confirm.
- Claude Code 的错误结果不再当成成功回复。登录失败会提示重新运行 `claude setup-token`，错误信息里不包含 stderr 或令牌。
- Deleting a workspace from the web app is no longer blocked by the hub CORS preflight.
- Clicking a reason in an entry's Why tab opens that history version and scrolls the chat to the source message for that version.
