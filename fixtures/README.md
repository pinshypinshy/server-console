# fixtures

境界のJSON（設計メモの「インターフェースの取り決め」）のサンプル。読む側のテストに使う。

| フォルダ | 出どころ |
| --- | --- |
| `session-manager/` | session-manager の `samples/` の写し（`status.json`、`notifications/<kind>.json`）。手で直さず、書く側のサンプルが変わったら写し直す |
| `agent-cron/notifications/` | 取り決めから自作したもの。agent-cron のサンプルに置き換えるまでの仮 |

通知のファイル名は `<kind>.json` で、inbox に置く `<id>.json` とは違う。テストで inbox に置くときは `test/helpers/fixtures.ts` が `<id>.json` に名前を変える。
