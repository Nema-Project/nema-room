<div align="center">

<img src="docs/design/brand/nema-room-preview.png" width="96" height="96" alt="Nema Room" />

<h1>Nema Room</h1>

<p><strong>議論から実装まで、プロジェクトの理解を揃える。</strong></p>

<p>
<a href="https://github.com/Nema-Project/nema-room/releases/latest"><img src="https://img.shields.io/github/v/release/Nema-Project/nema-room?style=flat-square&color=555" alt="Latest release" /></a>
<a href="https://github.com/Nema-Project/nema-room/actions/workflows/ci.yml"><img src="https://github.com/Nema-Project/nema-room/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
<a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-555?style=flat-square" alt="License: MIT" /></a>
</p>

<p>
<a href="https://github.com/Nema-Project/nema-room/releases/latest">ダウンロード</a> ·
<a href="#クイックスタート">クイックスタート</a> ·
<a href="#議論から実装まで">ワークフロー</a> ·
<a href="#ドキュメントとフィードバック">ドキュメント</a> ·
<a href="ROADMAP.md">ロードマップ</a>
</p>

<p><a href="README.zh.md">简体中文</a> · <a href="README.md">English</a> · <strong>日本語</strong></p>

</div>

Nema Room は、ソフトウェアプロジェクトの理解を揃えるための、手元で動くコパイロットです。依頼や制約、トレードオフは散らばりやすく、同じ要件でも読み方が分かれることがあります。ここで Agent と議論し、出典と Git の履歴を残し、自分の発言と Agent の推論を分け、食い違いを計画にする前に解消します。承認した spec と plan を **Codex や Claude Code** に渡し、コミット報告は議論へ戻します。

<img src="docs/screenshots/room-ja.png" width="1100" alt="請求書エクスポートの議論と、知識パネルに整理された要件・決定・未回答の質問。" />

<p align="center"><sub>サンプルの議論と、確認・修正・追跡できる知識の項目。</sub></p>

<a id="主な機能"></a>

## Nema Room でできること

- **タグで探す。** 知識項目にタグを付け、パネルを単一タグで絞り込み、`@` で有効な項目のメンションに展開できます。共有ページにもタグが表示されます。
- **理解を揃える。** 散らばった記録を一つの記録にまとめます。新しい発言が有効な決定と食い違うときは、コパイロットがスレッドで尋ね、あなたの判断を待ちます。
- **判断の根拠を残す。** 要件、決定、トレードオフ、未解決の質問に出典を保持。ユーザーの発言と Agent の推論を区別します。
- **知識をバージョン管理。** 変更は Git に記録。項目を修正・取り下げても、履歴と出典は残ります。
- **コードを踏まえて議論。** ローカルリポジトリを登録し、メインブランチのコミット済みコードを検索。図の生成や、古くなった図の表示にも対応します。
- **意図を引き継ぐ。** 開発パッケージを生成し、不明点を解消。人が spec と plan を承認してから、コーディング Agent に渡します。
- **証拠を議論に戻す。** コミット報告を要件に結び付け、その Git の証拠を議論の中で確認します。

**なぜ Nema？** 名は根回しに由来します。決定の前に理解を揃えつつ、食い違いも根拠も見える形で残します。

<sub>日本語・英語・中国語の UI · ライト／ダークテーマ · 独立した議論スレッド</sub>

<details>
<summary>要件の根拠を見る</summary>

元の発言と記録した理由を確認し、ユーザーの発言と Agent の推論を区別できます。

<img src="docs/screenshots/entry-ja.png" width="1100" alt="元の発言、記録した理由、根拠の種類を示す要件。" />

</details>

## クイックスタート

<a id="デスクトップアプリプレビュー"></a>

### デスクトップアプリ

| プラットフォーム | [最新リリース](https://github.com/Nema-Project/nema-room/releases/latest)から |
| --- | --- |
| Windows x64 | `.exe` インストーラー、または `.zip` ポータブル版（展開して `Nema.exe` を実行）。どちらか一方 |
| macOS · Apple シリコン | `.dmg` |
| Linux / Intel Mac | [Web / Compose](#web--compose) を使用 |

1. [Git 2.31 以降](https://git-scm.com/downloads)をインストールしてから、Nema Room をインストールして開きます。ウィンドウはすぐ表示され、ローカルコアの起動中は起動画面と現在の段階が出ます。次に開くと、前回のワークスペースに戻ります。Node と DB は同梱されており、Docker は不要です。
2. **アプリ設定 → モデル**で ChatGPT サブスクリプション、Claude サブスクリプション、Responses API 互換の API キー、または OpenCode（専用 CLI でログイン）を接続します。同じページの一番下でアカウントを追加できます。[複数アカウントと自動ルーティング](docs/guide.ja.md#accounts)を参照してください。
3. ワークスペースを作成して議論を始めます。コードの文脈が必要になったら、ローカルリポジトリを登録します。

> **プレビュー版。** Windows 版は未署名、macOS 版はアドホック署名で未公証です。リリースのチェックサムでダウンロードを確認してください。macOS が開くのを拒否する場合は、アプリを「アプリケーション」フォルダにコピーしてから `xattr -dr com.apple.quarantine "/Applications/Nema Room.app"` でダウンロードの隔離属性を外すか、「システム設定 → プライバシーとセキュリティ」で「このまま開く」を選んでください。アプリは新しいリリースを知らせますが、自動ではインストールしません。更新前に `~/.nema/desktop` をバックアップしてください。初回起動、ポータブル ZIP、制限は[デスクトップガイド](docs/guide.ja.md#desktop)を参照してください。

<a id="初回リリースの範囲と動作条件"></a>

### Web / Compose

PostgreSQL、hub、web はコンテナで、daemon はホストで動きます。Windows、macOS、Linux で **Node.js ≥ 24**、**Git**、**Docker**、**Docker Compose v2** が必要です。

```sh
git clone https://github.com/Nema-Project/nema-room.git
cd nema-room
# Linux と macOS のみ。Windows の Docker Desktop では不要です。
export NEMA_UID="$(id -u)" NEMA_GID="$(id -g)"
node scripts/setup.mjs --lang ja
```

ウィザードが依存関係を確認し、ソースからビルドしてサービスを起動し、モデル設定を案内します。既存の `.env` は保持されます。ホストの daemon を起動したままにして、[localhost:3000](http://localhost:3000) を開きます。確認のみ：`node scripts/setup.mjs --lang ja --check`。

daemon の agent ランタイムを設定するまで、空のホーム画面にはチェックリスト、ワークスペースには閉じられるバナーが表示され、メッセージが未設定の既定のアカウントで実行される場合は入力欄に注意が出ます。確認結果が「設定済み」になると、案内は出なくなります。「設定済み」は daemon を実行しているマシンでコマンドとローカルの認証情報ファイルが使える形式で存在することだけを意味し、トークンが有効であることやタスクが成功することは意味しません。リモート hub では、ブラウザではなく daemon を実行しているマシンで操作してください。そのマシンで `npx @nema-project/nema@<hub のバージョン> daemon --hub <hub の URL>` を実行して起動します。

プロキシ経由でしか外部に接続できないホストでは、`nema config set proxyEnv forward` で Claude Code と OpenCode のタスクが daemon のプロキシ環境を使って API に接続できます。標準では転送しません。[プロキシ設定とダウングレード](docs/guide.ja.md#models)を参照してください。

**クローンせずに使う。** `v0.1.6` 以降の各リリースには、hub と web のイメージをそのバージョンに固定した `docker-compose.yml` が付きます。多アーキテクチャのワークフローで公開するリリースは `linux/amd64` と `linux/arm64` に対応し、Docker がホストのアーキテクチャを自動選択します。過去のリリースタグは変わらず、arm64 を含まない場合があります。ホストの daemon は `npm i -g @nema-project/nema@<バージョン>` で同じバージョンを入れます。hub、web、daemon は一致している必要があり、自動では更新されません。手順のスクリプト、更新方法、ポートは[インストールガイド](docs/guide.ja.md#source-installation)と [Web / Compose の動作条件](docs/guide.ja.md#requirements)を参照してください。

### リモート hub（複数ユーザー）

リモート hub は、信頼できるネットワーク上の小規模チーム向けの任意の形態です。1 つのスタンドアロン hub がチーム全体に提供され、PostgreSQL と web UI をバックエンドとします。各メンバーは自分のマシンで自分の daemon を実行し、モデル認証情報とリポジトリのチェックアウトは各人のマシンに残ります。一人で使う場合の動作は変わりません。`NEMA_HUB_REMOTE=1` を設定しない限り hub の動作はこれまで通りで、デスクトップ版がこの形態を有効にすることはありません。

> **信頼できるネットワークでのみ。** リモート形態は LAN または自前の VPN 内でのみサポートされます。hub 自身は TLS 終端を行わず、証明書も管理しません。hub を公共インターネットに直接公開してはいけません。

| 変数 | 意味 |
| --- | --- |
| `NEMA_HUB_REMOTE=1` | リモート形態を有効にします。スタンドアロン hub 専用です。 |
| `NEMA_HUB_ALLOWED_HOSTS` | hub が応答する Host。ホスト名または `host:port` をカンマ区切りで指定します（例: `hub.example.lan`）。ループバック（`127.0.0.1` / `localhost`）は常に許可され、それ以外は 403 になります。リモート形態がオンのときのみ有効です。 |
| `NEMA_HUB_HOST` | hub のバインドアドレス。たとえばコンテナ内の `0.0.0.0`。Compose ファイルはすでに `0.0.0.0` にバインドしています。スタンドアロン hub の既定値は `127.0.0.1` のままです。 |
| `NEMA_WEB_ORIGIN` | 認証情報付きで hub を呼び出せる web オリジン。カンマ区切り。ブラウザが実際に使う web ページのオリジン（hub と同じ TLS 終端リバースプロキシで提供する場合の web ページのオリジン `https://nema.example.lan` など）を必ず含めてください。 |
| `NEMA_HUB_PUBLIC_URL` | リモート daemon が到達しなければならない hub の公開オリジン（例: `https://hub.example.lan`）。hub の前に TLS 終端リバースプロキシがある場合に設定します。設定しない場合、daemon は自分の接続時のアドレスを使います。プロキシ越しでは `http://` になります。 |
| `NEMA_HUB_URL` | （web コンテナ）ブラウザが hub に到達するための URL。リモート形態では hub の LAN アドレスに設定します。 |

Compose は既定で hub と web のポートを `127.0.0.1` にのみ公開します。LAN に提供するには、ポートを LAN インターフェースに公開します。hub は `ports:` を変更し、web は `NEMA_WEB_BIND` を LAN アドレスに設定するか、リバースプロキシ経由で提供します。`NEMA_WEB_ORIGIN` は `.env` で web ページのオリジンに、`NEMA_HUB_URL` はブラウザが hub に到達するためのアドレスに設定してください。hub のポートだけを公開しても、他のマシンからはログインページを開けません。

構築手順：リモート用の変数を設定して hub を起動します。hub が `<dataDir>/bootstrap-token` に書き込むワンタイムのブートストラップトークン（権限 `0600`、パスは hub のログに出力。Compose では `docker compose logs hub` で確認するか、`${NEMA_DATA_HOST_DIR:-~/.nema/data}/bootstrap-token` を読みます）を使い、`POST /api/auth/bootstrap` で最初のアカウントを作成します。そのレスポンスの `userId`（`usr_…`）をアカウントとして web のログインページにサインインし、次の人を招待します（`POST /api/auth/invites`、相手は `POST /api/auth/invites/accept` で受け入れ、レスポンスに相手の `userId` が含まれます。現在は API でのみ受け入れられ、web のページはありません）。相手をワークスペースに追加します（`POST /api/workspaces/:id/members`）。各自が**アプリ設定 → daemon**で登録コードを生成し、自分の daemon を登録します（`nema daemon register --hub <hub の URL>`、続けて `nema daemon --hub <hub の URL>`）。ワークスペースを読めるのはメンバーのみです。ホストレベルのルートは hub 管理者のみが使え、それ以外のサインイン済みアカウントは 403 になります。

リモート形態ではセッション cookie は常に `Secure` 付きです。そのためブラウザは `https` で hub に到達しなければなりません。自分で用意したリバースプロキシを使ってください。リモート形態では web のログインページも HTTPS で提供しなければなりません。同じリバースプロキシで提供できます。LAN 上で平文 HTTP によって配信されるログインページは改ざんされてパスワードを盗まれるおそれがあり、hub の HTTPS ではそのページは保護されないためです。信頼できる VPN はネットワーク接続を保護するだけで、HTTPS の代わりにはなりません。VPN 経由でも LAN ホスト名に平文の `http://` でアクセスした場合、ブラウザから見えるのは HTTP のままで、cookie は送り返されないため、サインインは維持できません。`http://localhost` はブラウザがセキュアコンテキストとして扱うため、ループバック開発では引き続き使えます。セッション cookie は `SameSite=Lax` のため、web と hub は同一サイトに置かなければならず、クロスサイト構成はサポートしません。hub が `127.0.0.1:4400` の場合、web は `127.0.0.1:3000` で開いてください。`localhost` と `127.0.0.1` は別サイトなので、`localhost:3000` からその hub にはログインできません。詳しくは[リモート hub](docs/guide.ja.md#remote-hub-multi-user)を参照してください。

## 議論から実装まで

実装はループです。コミット報告は議論に戻ります。

1. **議論** — アイデアやトレードオフを送り、Agent の解釈を確認。`/thread` で独立した議論を始めます。
2. **接続** — **ワークスペース設定 → リポジトリ**でローカルリポジトリを登録し、コミット済みのコードを議論に取り込みます。
3. **整理** — `superpowers` を有効にし、active な要件から spec と plan を含む開発パッケージを生成。不明点に回答します。
4. **承認** — 人が確認・承認した後、コーディング Agent が取得。編集や再生成で承認は取り消されます。
5. **追跡** — コミット報告と、それに紐づく Git の証拠を議論へ戻します。

`@` でワークスペース全体のナレッジ項目、送信済みファイル、スレッドを検索できます。キーワードなしでは **次のメンション候補** または **Page Down** で古い候補を各グループ一ページ八件まで表示し、最初の 500 件に含まれない対象にも進めます。メンションは文脈への参照であり、決定を変更しません。

```text
Discussion → Requirements + decisions → Approved spec + plan → Coding agent
                      ↑                                           │
                      └──────────── Commit reports ────────────────┘
```

登録済みのコードリポジトリで、コーディング Agent は `nema wp list` と `nema wp get W-1` で開発パッケージを取得します。[CLI の報告と hooks](docs/guide.ja.md#workflow)を参照してください。デスクトップ版では[同梱の CLI ランチャー](docs/guide.ja.md#desktop)を使います。

> **`verified` には 2 種類あります。** *コミットは照合済み*：引用したコミットが存在し、main 上にあり、主張したファイルを変更したこと。テスト合格は意味しません。*受け入れ確認済み*：あなた自身が要件を確認したこと。

<a id="データプライバシー既知の制限"></a>

## データと利用範囲

- **ローカルに保存。** デスクトップのデータは `~/.nema/desktop`。Web / Compose は PostgreSQL とローカルの知識 Git リポジトリを使用します。
- **モデルに文脈を送信。** チャット、知識、添付、ツールが返すコードは選択したモデルプロバイダーに送られます。ローカル保存はオフライン推論ではありません。
- **拡張はあなたが切り替え。** プラグインページで拡張、Skill、MCP サーバーを有効化・無効化・インストール・削除できます。インストール済みのうち使えないものは件数が示されます。Skill は、ランタイムに足りないものと名前がフォルダと一致しないことを示します。このリリースでは MCP のツールを Agent に渡しません。
- **GitHub は任意。** プラグインはログイン済みのローカル `gh` を使い、登録済みリポジトリだけにアクセス。書き込みには別途許可が必要です。
- **コードグラフは必要なときにダウンロード。** コード検索のためにリポジトリを索引する Graphify は同梱していません。最初のグラフ操作（たとえばリポジトリの登録）でサイズを示して確認してから、上流の配布元から `~/.nema/runtime/graphify/` にダウンロードします。すべてのファイルを Nema 同梱のロックで確認し（アップグレードと、アップグレード済みコピーの修復は、そのアップグレードを解決したときに記録した候補ロックで確認します）、起動時には何もダウンロードしません。断ったりダウンロードに失敗したりしても、使えなくなるのはグラフ機能だけです。インストール済みのコピーが動かなくなったら、**ワークスペース設定 → コードとプラグイン**から再インストールできます（または `nema components install graphify --force`）。Nema Room をアップグレードした後、以前インストールしたコピーは同梱のロックと一致しない場合に無効化されます。そのページから一度再インストールすればグラフ機能が戻ります。ワークスペースに生成済みのグラフには影響しません。**アプリ設定 → コンポーネント**にはミラーとオフラインスイッチがあり、Graphify がインストール済みなら更新を確認して（バージョンのメタデータは既定で `pypi.org` から読み、同梱の wheel は `files.pythonhosted.org` から取得します。自動は 1 日 1 回まで、手動の「アップデートを確認」は制限なし）、明示的にアップグレードしたり同梱版に戻したりできます。ネットワークのないマシンでは、別の場所で `nema components pack` で作ったパックを `nema components import` で取り込めます。npm と Compose のホスト daemon も同じ流れです。[コードグラフのコンポーネント](docs/guide.ja.md#components)を参照してください。
- **ローカル利用向け。** 一つのワークスペースの知識ベースへの読み取り専用共有リンクを作成・取消できます。リンクトークンはハッシュ化して保存され、平文では保存されません。公開の複数ユーザー認証は今もありません。任意のリモート hub は信頼できるネットワーク向けにのみアカウントを追加します（上記参照）。複数端末の同期、自動バックアップ、ホスト型のチームアカウントは未対応です。
- **メッセージに作成者を記録。** 一人で使う場合は何も変わらず、以前のメッセージに作成者は補完されません。「アプリ設定 → 一般」で設定した表示名がモデルに送られるのは、ワークスペースのメンバーが 2 人以上のときだけです。共有ページに人は表示されません。

詳しく：[保存先・バックアップ・既知の制限](docs/guide.ja.md#data) · [プラグイン・Skill・MCP](docs/guide.ja.md#models) · [添付](docs/guide.ja.md#attachments)。ソースリポジトリのコピーは、アプリデータのバックアップではありません。

<a id="モデルの実行方式"></a>
<a id="開発とアップグレード"></a>

ソース開発では `npm run dev -w apps/web` が `NEMA_SHARE_SOURCE_DEV=1` を明示的に有効にし、web を `127.0.0.1` にバインドします。開発モードでのみ、ラッパーの peer ヘッダーがない場合に実際の TCP 接続元がプライベートアドレスか確認します。本番はラッパーのヘッダーが必須で、この設定は公開インターネットでの共有を有効にしません。

## ドキュメントとフィードバック

| ドキュメント | 内容 |
| --- | --- |
| [ユーザーガイド](docs/guide.ja.md) | インストール、モデル設定、デスクトップ操作、CLI、バックアップ、更新 |
| [技術リファレンス](docs/reference.zh-CN.md) · 中文 | コマンド、開発パッケージの書式、プラグイン、実装の詳細 |
| [貢献ガイド](CONTRIBUTING.md) · 中文 | 開発環境、ディレクトリ構成、チェック |
| [Agent 開発ガイド](AGENTS.md) | ローカル・リモートのコーディング Agent 共通の規約 |
| [デスクトップビルドガイド](scripts/desktop/README.md) | ネイティブビルド、同梱ツール、パッケージング |
| [ロードマップ](ROADMAP.md) · 中文 | 安定化の優先順位と受け入れの根拠 |
| [変更履歴](CHANGELOG.md) | 各リリースの変更 |

不具合やアイデアは [issue](https://github.com/Nema-Project/nema-room/issues/new/choose) へ。OS、インストール方法、機密情報を除いたエラーを記載してください。日本語・英語・中国語での貢献を歓迎します。

セキュリティ上の問題は[非公開の脆弱性報告](https://github.com/Nema-Project/nema-room/security/advisories/new)から送り、[セキュリティポリシー](SECURITY.md)を確認してください。公開 issue や PR に機密情報を書かないでください。

---

[MIT](LICENSE) © Nema-Project contributors。第三者のライセンスと出典：[archify](vendor/archify/VENDORED.md) · [superpowers rules](vendor/superpowers-rules/VENDORED.md)。
