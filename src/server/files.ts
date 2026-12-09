// ダウンロード。設定で公開したフォルダ（downloadRoots）の下だけを、一覧してダウンロードできるようにする。
// 外に出る道（..、シンボリックリンク、絶対パス）は、文字列の検査と、実際の場所（realpath）の検査の二重で止める。
import { lstat, readdir, realpath, stat } from "node:fs/promises";
import { join, sep } from "node:path";
import type { DownloadRoot } from "./config.ts";

export type FileEntry = { name: string; kind: "dir" | "file"; size: number; modifiedAt: string };

export type FilesError = { status: 400 | 404; message: string };
export type FilesResult<T> = { ok: true; value: T } | { ok: false; error: FilesError };

const notFound: FilesError = { status: 404, message: "見つからない" };

/** 画面から来る相対パスを検査する。空はフォルダの先頭。隠しファイル（. で始まる名前）には入らない。 */
export function parseRelPath(rel: string): string[] | null {
  if (rel === "") return [];
  if (rel.includes("\0") || rel.startsWith("/") || rel.includes("\\")) return null;
  const parts = rel.split("/");
  if (parts.some((p) => p === "" || p === "." || p === ".." || p.startsWith("."))) return null;
  return parts;
}

function inside(rootReal: string, target: string): boolean {
  return target === rootReal || target.startsWith(rootReal + sep);
}

/** 公開したフォルダの下の、実際の場所を返す。外を指していたら null。 */
async function resolveInside(root: DownloadRoot, rel: string): Promise<FilesResult<string>> {
  const parts = parseRelPath(rel);
  if (parts === null) return { ok: false, error: { status: 400, message: "パスの形が正しくない" } };
  let rootReal: string;
  let real: string;
  try {
    rootReal = await realpath(root.path);
    real = await realpath(join(rootReal, ...parts));
  } catch {
    return { ok: false, error: notFound };
  }
  if (!inside(rootReal, real)) return { ok: false, error: notFound };
  return { ok: true, value: real };
}

export async function listDir(root: DownloadRoot, rel: string): Promise<FilesResult<FileEntry[]>> {
  const r = await resolveInside(root, rel);
  if (!r.ok) return r;
  const rootReal = await realpath(root.path);
  let names: string[];
  try {
    if (!(await stat(r.value)).isDirectory()) return { ok: false, error: { status: 400, message: "フォルダではない" } };
    names = await readdir(r.value);
  } catch {
    return { ok: false, error: notFound };
  }
  const entries: FileEntry[] = [];
  for (const name of names) {
    if (name.startsWith(".")) continue;
    const p = join(r.value, name);
    try {
      let s = await lstat(p);
      if (s.isSymbolicLink()) {
        // リンクは、指す先が公開したフォルダの中にあるときだけ見せる。
        const target = await realpath(p);
        if (!inside(rootReal, target)) continue;
        s = await stat(target);
      }
      if (s.isDirectory() || s.isFile()) {
        entries.push({ name, kind: s.isDirectory() ? "dir" : "file", size: s.isFile() ? s.size : 0, modifiedAt: s.mtime.toISOString() });
      }
    } catch {
      // 読めないもの（壊れたリンクなど）は出さない
    }
  }
  entries.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name, "ja") : a.kind === "dir" ? -1 : 1));
  return { ok: true, value: entries };
}

export async function fileForDownload(
  root: DownloadRoot,
  rel: string,
): Promise<FilesResult<{ path: string; name: string; size: number }>> {
  if (rel === "") return { ok: false, error: { status: 400, message: "ファイルを指定していない" } };
  const r = await resolveInside(root, rel);
  if (!r.ok) return r;
  const s = await stat(r.value);
  if (!s.isFile()) return { ok: false, error: { status: 400, message: "ファイルではない" } };
  return { ok: true, value: { path: r.value, name: rel.split("/").at(-1)!, size: s.size } };
}

/** Content-Disposition の filename*（RFC 6266・5987）。日本語の名前もそのまま保存されるように。 */
export function contentDisposition(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}
