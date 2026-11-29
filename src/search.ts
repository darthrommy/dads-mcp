import { plainMdx } from "./mdx.js";
import { githubFileUrl, githubPathUrl, SHARED } from "./repos/github.js";
import type { ComponentEntry, PageDoc, RepoKind, RepoSnapshot } from "./types.js";

/** guide: ガイドラインサイトのページ。html / react: example components の .md */
export type SearchKind = "guide" | RepoKind;

export interface SearchDoc {
  kind: SearchKind;
  path: string;
  url: string;
  title: string;
  markdown: string;
  /** リポジトリの文書のとき、コンポーネントのディレクトリとファイル */
  ref?: { dir: string; file: string };
  /** 共通ファイルの文書のとき、リポジトリのルートからの相対パス */
  repoPath?: string;
}

export interface SearchSection {
  kind: SearchKind;
  ref?: { dir: string; file: string };
  /** 共通ファイルの文書のとき、リポジトリのルートからの相対パス */
  repoPath?: string;
  path: string;
  url: string;
  title: string;
  heading: string;
  text: string;
}
export interface SearchIndex {
  sections: SearchSection[];
  grams: Record<string, number[]>;
}
export interface SearchHit {
  kind: SearchKind;
  ref?: { dir: string; file: string };
  /** 共通ファイルの文書のとき、リポジトリのルートからの相対パス */
  repoPath?: string;
  title: string;
  heading: string;
  url: string;
  snippet: string;
  score: number;
}

const norm = (s: string) => s.normalize("NFKC").toLowerCase();

function bigrams(s: string): Set<string> {
  const out = new Set<string>();
  const chars = [...s];
  for (let i = 0; i + 1 < chars.length; i++) {
    const g = chars[i] + chars[i + 1];
    if (!/\s/.test(g)) out.add(g);
  }
  return out;
}

/** リンクと画像を、文字列だけにする。URL や画像のパスに検索語が当たらないようにする */
function stripTargets(md: string): string {
  const link = /!?\[((?:[^[\]]|\\[[\]])*)\]\([^()\s]+(?:\s+"[^"]*")?\)/g;
  // [![代替](画像)](リンク) は、内側、外側の順に外れる
  return md.replace(link, "$1").replace(link, "$1");
}

function splitSections(page: SearchDoc): SearchSection[] {
  const sections: SearchSection[] = [];
  let heading = page.title;
  let lines: string[] = [];
  const flush = () => {
    const text = lines.join("\n").trim();
    if (text || heading !== page.title) {
      sections.push({ kind: page.kind, ...(page.ref ? { ref: page.ref } : {}), ...(page.repoPath ? { repoPath: page.repoPath } : {}), path: page.path, url: page.url, title: page.title, heading, text });
    }
    lines = [];
  };
  for (const line of stripTargets(page.markdown).split("\n")) {
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    if (h && h[1] === "#") continue;
    if (h) {
      flush();
      heading = h[2].trim();
    } else {
      lines.push(line);
    }
  }
  flush();
  return sections;
}

const KATAKANA = /^[゠-ヿー]+$/;
const ASCII_WORD = /^[a-z0-9]+$/;

/**
 * needle の出現数。カタカナだけ、または半角英数字だけの語が、より長い同じ種類の語の一部として出てくるとき
 * （「グラフ」が「タイポグラフィ」の中、「lang」が「language」の中にあるなど）は 0.1 と数える
 */
function countOf(hay: string, needle: string): number {
  const script = KATAKANA.test(needle) ? KATAKANA : ASCII_WORD.test(needle) ? ASCII_WORD : undefined;
  if (!script) return hay.split(needle).length - 1;
  const joins = (ch: string | undefined) => ch !== undefined && script.test(ch);
  let n = 0;
  for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + needle.length)) {
    n += joins(hay[i - 1]) || joins(hay[i + needle.length]) ? 0.1 : 1;
  }
  return n;
}

/** example components の .md と、共通ファイルの .md / .mdx を検索対象の文書にする */
export function repoSearchDocs(repos: RepoSnapshot[], components: ComponentEntry[]): SearchDoc[] {
  const docs: SearchDoc[] = [];
  for (const repo of repos) {
    for (const f of repo.shared) {
      const repoPath = SHARED[repo.kind][f.path];
      if (!repoPath || !/\.mdx?$/.test(f.path)) continue;
      docs.push({
        kind: repo.kind,
        repoPath,
        path: `${repo.kind}/${f.path}`,
        url: githubPathUrl(repo.kind, repoPath, repo.sha),
        title: f.path,
        markdown: plainMdx(f.content),
      });
    }
    for (const c of repo.components) {
      const entry = components.find((e) => (repo.kind === "html" ? e.htmlDir : e.reactDir) === c.dir);
      for (const f of c.files) {
        if (!f.path.endsWith(".md")) continue;
        docs.push({
          kind: repo.kind,
          ref: { dir: c.dir, file: f.path },
          path: `${repo.kind}/${c.dir}/${f.path}`,
          url: githubFileUrl(repo.kind, c.dir, f.path, repo.sha),
          title: `${entry?.nameJa ?? c.dir} ${c.dir}/${f.path}`,
          markdown: f.content,
        });
      }
    }
  }
  return docs;
}

export function buildSearchIndex(pages: PageDoc[], docs: SearchDoc[] = []): SearchIndex {
  const guides = pages.map((p): SearchDoc => ({ kind: "guide", path: p.path, url: p.url, title: p.title, markdown: p.markdown }));
  const sections = [...guides, ...docs].flatMap(splitSections);
  const grams: Record<string, number[]> = {};
  sections.forEach((s, i) => {
    for (const g of bigrams(norm(`${s.title}\n${s.heading}\n${s.text}`))) (grams[g] ??= []).push(i);
  });
  return { sections, grams };
}

export function searchIndex(index: SearchIndex, query: string, limit: number): SearchHit[] {
  const terms = norm(query).split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [];

  let candidates: Set<number> | undefined;
  for (const term of terms) {
    for (const g of bigrams(term)) {
      const ids = new Set(Object.hasOwn(index.grams, g) ? index.grams[g] : []);
      candidates = candidates ? new Set([...candidates].filter((i) => ids.has(i))) : ids;
    }
  }
  const pool = candidates ? [...candidates] : index.sections.map((_, i) => i);

  const hits: SearchHit[] = [];
  for (const i of pool) {
    const s = index.sections[i];
    const title = norm(s.title);
    const heading = norm(s.heading);
    const text = norm(s.text);
    if (!terms.every((t) => title.includes(t) || heading.includes(t) || text.includes(t))) continue;
    let score = 0;
    for (const t of terms) {
      score += countOf(text, t);
      if (countOf(title, t) >= 1 || countOf(heading, t) >= 1) score += 3;
    }
    hits.push({
      kind: s.kind,
      ...(s.ref ? { ref: s.ref } : {}),
      ...(s.repoPath ? { repoPath: s.repoPath } : {}),
      title: s.title,
      heading: s.heading,
      url: s.url,
      snippet: snippet(s.text, terms),
      score,
    });
  }
  hits.sort((a, b) => b.score - a.score);
  return hits.slice(0, limit);
}

function snippet(text: string, terms: string[]): string {
  const longest = [...terms].sort((a, b) => b.length - a.length)[0];
  const lower = text.normalize("NFKC").toLowerCase();
  const source = text.normalize("NFKC");
  const at = Math.max(0, lower.indexOf(longest));
  const start = Math.max(0, at - 40);
  return source.slice(start, at + longest.length + 40).replace(/\s+/g, " ").trim();
}
