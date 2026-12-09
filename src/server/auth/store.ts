// 登録したパスキー（公開鍵）の保存。秘密鍵は端末から出ないので、ここにあるのは公開鍵と署名の回数だけ。
// それでも書き換えられると他人の鍵を足せるので、ファイルは本人だけが読み書きできるようにする。
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { dirname } from "node:path";
import { z } from "zod";

const storedCredentialSchema = z.strictObject({
  id: z.string().min(1),
  publicKey: z.string().min(1), // base64url
  counter: z.number().int().nonnegative(),
  transports: z.array(z.string()),
  label: z.string(),
  createdAt: z.iso.datetime({ offset: true }),
  lastUsedAt: z.iso.datetime({ offset: true }).nullable(),
});

const storeFileSchema = z.strictObject({
  schemaVersion: z.literal(1),
  /** 利用者は1人なので固定。パスキーを何個登録しても同じ値を使う。 */
  userId: z.string().min(1),
  credentials: z.array(storedCredentialSchema),
});

export type StoredCredential = z.infer<typeof storedCredentialSchema>;
type StoreFile = z.infer<typeof storeFileSchema>;

export class CredentialStore {
  private readonly file: string;
  private data: StoreFile;

  private constructor(file: string, data: StoreFile) {
    this.file = file;
    this.data = data;
  }

  static async open(file: string): Promise<CredentialStore> {
    let text: string | null = null;
    try {
      text = await readFile(file, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    if (text === null) {
      const fresh: StoreFile = { schemaVersion: 1, userId: randomBytes(16).toString("base64url"), credentials: [] };
      const store = new CredentialStore(file, fresh);
      await store.save();
      return store;
    }
    // 壊れていたら起動を止める。黙って空にすると、最初の登録コードが出て乗っ取りの入口になるため。
    return new CredentialStore(file, storeFileSchema.parse(JSON.parse(text)));
  }

  get userId(): string {
    return this.data.userId;
  }

  list(): readonly StoredCredential[] {
    return this.data.credentials;
  }

  find(id: string): StoredCredential | undefined {
    return this.data.credentials.find((c) => c.id === id);
  }

  async add(c: StoredCredential): Promise<void> {
    if (this.find(c.id)) throw new Error("同じパスキーがすでに登録されている");
    this.data = { ...this.data, credentials: [...this.data.credentials, c] };
    await this.save();
  }

  async recordUse(id: string, counter: number, at: string): Promise<void> {
    this.data = {
      ...this.data,
      credentials: this.data.credentials.map((c) => (c.id === id ? { ...c, counter, lastUsedAt: at } : c)),
    };
    await this.save();
  }

  private async save(): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.tmp-${process.pid}`;
    await writeFile(tmp, JSON.stringify(this.data, null, 2) + "\n", { mode: 0o600 });
    await rename(tmp, this.file);
  }
}
