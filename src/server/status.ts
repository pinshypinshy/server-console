import { readFile } from "node:fs/promises";
import { parseBoundaryJson, statusFileSchema, type ParseError, type StatusFile } from "../shared/boundary.ts";

export type StatusReadError = ParseError | { kind: "missing"; message: string };
export type StatusReadResult = { ok: true; value: StatusFile } | { ok: false; error: StatusReadError };

/** session-manager が書き出す status.json を読む。ファイルがないのは「まだ動いていない」ので、壊れているのとは分ける。 */
export async function readStatus(file: string): Promise<StatusReadResult> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") {
      // 場所（ユーザー名を含むパス）は画面に出さない。
      return { ok: false, error: { kind: "missing", message: "status.json がない（session-manager がまだ書き出していない）" } };
    }
    throw e;
  }
  return parseBoundaryJson(text, statusFileSchema);
}
