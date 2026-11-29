import type { Http } from "../http.js";
import { readTarFiles } from "../tarball.js";
import type { ComponentFile, RepoComponent, RepoKind, RepoSnapshot } from "../types.js";

export const REPOS: Record<RepoKind, string> = {
  html: "design-system-example-components-html",
  react: "design-system-example-components-react",
};

const OWNER = "digital-go-jp";
const INCLUDE: Record<RepoKind, RegExp> = {
  html: /\.(md|html|css|js|ts|tsx)$/,
  react: /\.(md|html|css|ts|tsx)$/,
};
const EXCLUDE: Record<RepoKind, RegExp> = {
  html: /(\.stories\.ts|\.(vrt|test|unit)\.js|\.mdx)$/,
  react: /\.mdx$/,
};
/** src/components の外から取り込むファイル。保存するときの名前 → リポジトリのルートからの相対パス */
export const SHARED: Record<RepoKind, Record<string, string>> = {
  html: { "global.css": "src/global.css" },
  react: {
    "getting-started.mdx": "src/docs/getting-started.mdx",
    "tailwind.config.js": "tailwind.config.js",
    "postcss.config.js": "postcss.config.js",
    "globals.css": ".storybook/globals.css",
    "using-with-react-v18.md": "docs/using-with-react-v18.md",
    "package.json": "package.json",
  },
};
const COMPONENT_PATH = /^[^/]+\/src\/components\/([^/]+)\/(.+)$/;
const ROOT_PATH = /^[^/]+\/(.+)$/;

export function tarballUrl(kind: RepoKind): string {
  return `https://codeload.github.com/${OWNER}/${REPOS[kind]}/tar.gz/refs/heads/main`;
}

/** repoPath はリポジトリのルートからの相対パス（"src/global.css" など） */
export function githubPathUrl(kind: RepoKind, repoPath: string, sha?: string): string {
  return `https://github.com/${OWNER}/${REPOS[kind]}/blob/${sha ?? "main"}/${repoPath}`;
}

export function githubFileUrl(kind: RepoKind, dir: string, file: string, sha?: string): string {
  return githubPathUrl(kind, `src/components/${dir}/${file}`, sha);
}

export async function extractRepo(tgz: Buffer, kind: RepoKind): Promise<{ components: RepoComponent[]; shared: ComponentFile[] }> {
  const sharedName = (p: string) => {
    const rel = ROOT_PATH.exec(p)?.[1];
    return Object.entries(SHARED[kind]).find(([, repoPath]) => repoPath === rel)?.[0];
  };
  const files = await readTarFiles(tgz, (p) => {
    if (sharedName(p)) return true;
    const m = COMPONENT_PATH.exec(p);
    return !!m && INCLUDE[kind].test(m[2]) && !EXCLUDE[kind].test(m[2]);
  });
  const byDir = new Map<string, RepoComponent>();
  const shared: ComponentFile[] = [];
  for (const [p, content] of files) {
    const name = sharedName(p);
    if (name) {
      shared.push({ path: name, content });
      continue;
    }
    const [, dir, rel] = COMPONENT_PATH.exec(p)!;
    if (!byDir.has(dir)) byDir.set(dir, { dir, files: [] });
    byDir.get(dir)!.files.push({ path: rel, content });
  }
  const components = [...byDir.values()].sort((a, b) => a.dir.localeCompare(b.dir));
  for (const c of components) c.files.sort((a, b) => a.path.localeCompare(b.path));
  shared.sort((a, b) => a.path.localeCompare(b.path));
  return { components, shared };
}

export async function fetchRepo(http: Http, kind: RepoKind): Promise<RepoSnapshot> {
  const { components, shared } = await extractRepo(await http.buffer(tarballUrl(kind)), kind);
  let sha: string | undefined;
  try {
    const res = await http.json<{ sha?: string }>(`https://api.github.com/repos/${OWNER}/${REPOS[kind]}/commits/main`, {
      Accept: "application/vnd.github+json",
    });
    sha = typeof res.sha === "string" ? res.sha : undefined;
  } catch {
    sha = undefined;
  }
  return { kind, sha, components, shared };
}

/** 共通ファイルが上流で見つからなかったときの警告 */
export function missingSharedWarnings(repo: RepoSnapshot): string[] {
  const have = new Set(repo.shared.map((f) => f.path));
  return Object.entries(SHARED[repo.kind])
    .filter(([name]) => !have.has(name))
    .map(([, repoPath]) => `${REPOS[repo.kind]} の ${repoPath} が見つかりません`);
}
