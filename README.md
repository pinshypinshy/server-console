# server-console

自宅の macOS サーバーを、出先のスマートフォンから扱うための自分専用の管理 Web アプリ。iPhone のホーム画面に追加して使う。

- ログイン状態の一覧と、サイトごとのログインのボタン（[session-manager](#ほかのリポジトリとの関係) を起動する）
- llm-gateway のキーの発行・失効・上限の変更と、キーごとの使用量（llm-gateway の管理の窓口に問い合わせる）
- プッシュ通知（session-manager と agent-cron からの通知を Web Push で送る）と、通知の履歴
- サーバーの画面のスクショ
- 設定で公開したフォルダからのファイルのダウンロード

コマンド実行は作らない。設計の判断は [docs/design.md](docs/design.md) にある。

## 仕組み

- Node.js のプロセス1つが、API とビルド済みの画面の両方を返す。`127.0.0.1:7480` だけで待ち受け、Tailscale Serve が tailnet の中だけに HTTPS で中継する
- ログインはパスキー（WebAuthn）が必須
- データベースは使わない。設定・状態・通知はすべて JSON ファイル

| 役割 | 使っているもの |
| --- | --- |
| 言語・実行環境 | TypeScript、Node.js v26（`.ts` をそのまま動かす） |
| サーバー | Hono、@hono/node-server |
| 画面 | Preact、esbuild |
| 境界の JSON の検証 | zod |
| パスキー | @simplewebauthn/server・browser |
| プッシュ通知 | web-push |
| テスト | node:test |

## 必要なもの

- macOS（`launchctl`・`screencapture`・`qlmanage` を使う）
- Node.js v26 以上
- Xcode コマンドラインツール（起動用アプリのビルドに clang と codesign を使う）
- Tailscale（MagicDNS と HTTPS の証明書を有効にしたもの）

## 準備

```sh
npm ci
npm run build            # 型の検査と画面のビルド（dist/web/）
npm run build:launcher   # 起動用アプリ（build/ServerConsoleLauncher.app）
```

設定を `~/.config/server-console/config.json` に置く（例は [config.example.json](config.example.json)）。

| キー | 中身 |
| --- | --- |
| `rpId` | パスキーの RP ID。マシンの完全なホスト名（例：`example-host.tail0000.ts.net`） |
| `origin` | 画面を開く URL。`https://` と `rpId` |
| `allowedTailscaleLogins` | 省略可。使ってよい Tailscale の利用者。Tailscale Serve が渡すヘッダーで追加の確認をする |
| `downloadRoots` | 省略可。ダウンロードで公開するフォルダ（`id`・`name`・`path`）。書き換えると起動し直さずに反映される |
| `llmGateway` | 省略可。llm-gateway の管理の窓口のソケット（`socket`、絶対パス）。省略すると LLM の画面は使えない |

設定がないと、API とログインはすべて 503 を返す。

Tailscale Serve で中継する：

```sh
tailscale serve --bg 7480
```

## 常に動かす（LaunchAgent）

```sh
mkdir -p ~/Library/Logs/server-console
node scripts/launchagent.ts print > ~/Library/LaunchAgents/com.yuki.server-console.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.yuki.server-console.plist
```

- `print` は plist を標準出力に出すだけ。置く・読み込むのは手で行う
- node は起動用アプリを通して動かす。画面収録の許可をこのアプリだけに持たせ、launchd から node で動くほかのプログラムに許可が届かないようにするため
- コードを変えたら、`npm run build:web` のあと `launchctl kickstart -k gui/$(id -u)/com.yuki.server-console` で起動し直す。起動し直すと、ログインし直しになる
- ログは `~/Library/Logs/server-console/server.log`

## 最初に使うとき

1. iPhone の Safari で `origin` の URL を開き、「ホーム画面に追加」する
2. ホーム画面のアプリを開き、サーバーのログに出る登録コード（15分だけ有効）と端末の名前を入れて、最初のパスキーを登録する
3. 「設定」の「この端末で通知を受け取る」を押す（iOS ではホーム画面に追加したアプリでだけ使える）
4. 最初にスクショを撮ると、サーバーの画面に画面収録の許可を求めるダイアログ（「ServerConsoleLauncher」）が出る。許可して、サーバーを起動し直す
5. スクショはディスプレイを点けてから撮る。ディスプレイが消えたときに画面をロックする設定のままだと、ロック画面しか写らない。ふつうの画面を撮りたいなら、システム設定の「ロック画面」で、ディスプレイがオフになったときにパスワードを要求しない設定にする

## 開発

```sh
npm test            # テスト
npm run typecheck   # 型の検査（サーバー・画面と、Service Worker）
npm start           # LaunchAgent を使わずに動かす
sh scripts/build-icons.sh   # assets/icon.svg を変えたときだけ。できた PNG はコミットする
```

| フォルダ | 中身 |
| --- | --- |
| `src/server/` | API、認証、通知の受け取り、プッシュ通知、スクショ、ダウンロード |
| `src/web/` | 画面と Service Worker |
| `src/shared/` | 境界の JSON のスキーマ、サーバーと画面で共有する型 |
| `fixtures/` | 境界の JSON のサンプル（[fixtures/README.md](fixtures/README.md)） |
| `launcher/` | 起動用アプリのソース |
| `scripts/` | 画面・起動用アプリ・アイコンのビルド、LaunchAgent の plist の生成 |

## ほかのリポジトリとの関係

| リポジトリ | やりとり |
| --- | --- |
| session-manager（ログイン機能） | ログイン状態の `status.json` を読む。ログインは、そのサイトの LaunchAgent を `launchctl kickstart` で起動するだけ |
| llm-gateway | 管理の窓口（Unix ドメインソケット）に問い合わせる。窓口の形は llm-gateway の設計書9章 |
| agent-cron（作業の予約） | 通知を受け取る |

どちらも、通知を `~/Library/Application Support/server-console/inbox/` に1件1ファイルの JSON で置く。境界の JSON の形の正本は、リポジトリの外の設計メモにある。`src/shared/boundary.ts` はその写しで、読み込むたびに検証する。
