import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { SearchIndex } from "../search.js";
import {
  type ComponentEntry,
  type Manifest,
  type PageDoc,
  type RepoComponent,
  type RepoKind,
  type RepoSnapshot,
  SCHEMA_VERSION,
  type ThemePlugin,
  type TokenSnapshot,
} from "../types.js";
import { CURRENT, FILES, parsePage, repoDir, sharedDir } from "./layout.js";

async function listFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((e) => e.isFile())
    .map((e) => path.relative(dir, path.join(e.parentPath ?? (e as unknown as { path: string }).path, e.name)).split(path.sep).join("/"))
    .sort();
}

async function listFilesIfAny(dir: string): Promise<string[]> {
  try {
    return await listFiles(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    return [];
  }
}

async function readRepo(root: string, kind: RepoKind, sha?: string): Promise<RepoSnapshot> {
  const base = repoDir(root, kind);
  const byDir = new Map<string, RepoComponent>();
  const files = await listFilesIfAny(base);
  for (const rel of files) {
    const [dir, ...rest] = rel.split("/");
    if (!byDir.has(dir)) byDir.set(dir, { dir, files: [] });
    byDir.get(dir)!.files.push({ path: rest.join("/"), content: await readFile(path.join(base, rel), "utf8") });
  }
  const sharedBase = sharedDir(root, kind);
  const shared = await Promise.all(
    (await listFilesIfAny(sharedBase)).map(async (rel) => ({ path: rel, content: await readFile(path.join(sharedBase, rel), "utf8") })),
  );
  return { kind, sha, components: [...byDir.values()], shared };
}

export class SnapshotStore {
  private readonly pages: Map<string, PageDoc>;

  private constructor(
    /** <cacheDir>/current */
    readonly root: string,
    readonly manifest: Manifest,
    readonly components: ComponentEntry[],
    readonly tokens: TokenSnapshot,
    readonly search: SearchIndex,
    readonly repos: Record<RepoKind, RepoSnapshot>,
    pages: PageDoc[],
    readonly themePlugin: ThemePlugin | undefined,
  ) {
    this.pages = new Map(pages.map((p) => [p.path, p]));
  }

  static async open(cacheDir: string): Promise<SnapshotStore | null> {
    const root = path.join(cacheDir, CURRENT);
    const read = (f: string) => readFile(path.join(root, f), "utf8");
    let manifest: Manifest;
    try {
      manifest = JSON.parse(await read(FILES.manifest)) as Manifest;
      if (typeof manifest !== "object" || manifest === null) throw new Error("manifest.json がオブジェクトではありません");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      console.error(`[dads-mcp] スナップショットの manifest を読めません: ${(e as Error).message}`);
      return null;
    }
    if (manifest.schemaVersion !== SCHEMA_VERSION) {
      console.error(`[dads-mcp] スナップショットの形式が古いため取り直します（schemaVersion ${manifest.schemaVersion}）`);
      return null;
    }
    try {
      const components = JSON.parse(await read(FILES.components)) as ComponentEntry[];
      if (!Array.isArray(components)) throw new Error("components.json が配列ではありません");
      const search = JSON.parse(await read(FILES.search)) as SearchIndex;
      const tokens: TokenSnapshot = {
        version: manifest.tokensVersion,
        css: await read(FILES.tokensCss),
        simpleCss: await read(FILES.tokensSimpleCss),
        json: JSON.parse(await read(FILES.tokensJson)) as Record<string, unknown>,
      };
      const pagesRoot = path.join(root, "pages");
      const pages: PageDoc[] = [];
      for (const rel of await listFiles(pagesRoot)) {
        if (!rel.endsWith(".md")) continue;
        const p = rel.slice(0, -3);
        pages.push(parsePage(await readFile(path.join(pagesRoot, rel), "utf8"), p));
      }
      const repos = {
        html: await readRepo(root, "html", manifest.repos.html),
        react: await readRepo(root, "react", manifest.repos.react),
      };
      const plugin = await read(FILES.themePlugin).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== "ENOENT") throw e;
        return undefined;
      });
      const themePlugin = plugin === undefined ? undefined : (JSON.parse(plugin) as ThemePlugin);
      return new SnapshotStore(root, manifest, components, tokens, search, repos, pages, themePlugin);
    } catch (e) {
      console.error(`[dads-mcp] スナップショットが壊れているため取り直します: ${(e as Error).message}`);
      return null;
    }
  }

  /** キャッシュ内のファイルの絶対パス */
  localPath(kind: RepoKind, dir: string, file: string): string {
    return path.join(repoDir(this.root, kind), dir, ...file.split("/"));
  }

  /** RepoSnapshot.shared のファイルのキャッシュ内の絶対パス */
  sharedPath(kind: RepoKind, file: string): string {
    return path.join(sharedDir(this.root, kind), ...file.split("/"));
  }

  getPage(p: string): PageDoc | undefined {
    return this.pages.get(p);
  }

  listPages(prefix: string): PageDoc[] {
    return [...this.pages.values()].filter((p) => p.path.startsWith(prefix)).sort((a, b) => a.path.localeCompare(b.path));
  }

  allPaths(): string[] {
    return [...this.pages.keys()].sort();
  }
}
