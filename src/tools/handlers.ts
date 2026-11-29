import path from "node:path";
import { normalizeName } from "../catalog.js";
import { type CollectedDep, collectDeps, fontLinkTags, type ParsedExample, parseExample, pickRepresentative } from "../examples.js";
import { analyzeGlobalCss, familyList, type GlobalCssAnalysis } from "../globalcss.js";
import { plainMdx } from "../mdx.js";
import { SHARED } from "../repos/github.js";
import { configPackages, installedInSteps } from "../repos/reactPackages.js";
import { type SearchKind, searchIndex } from "../search.js";
import { SITE_BASE, urlToPath } from "../site/sitemap.js";
import { pageFile } from "../snapshot/layout.js";
import type { SnapshotStore } from "../snapshot/store.js";
import { extractSpec, formatSpec } from "../spec.js";
import { annotateContrast, selectTokens, TOKEN_CATEGORIES, type TokenCategory, tokenUsage } from "../tokens/select.js";
import { THEME_PLUGIN } from "../tokens/themePlugin.js";
import type { ComponentEntry, ComponentFile, PageDoc, RepoKind } from "../types.js";
import { UPDATE_COMMAND } from "../version.js";
import { finalize, MAX_CHARS, notFound, type Source, suggest } from "./format.js";

export const COMPONENT_PARTS = ["overview", "usage", "accessibility", "html", "css", "js", "react", "spec", "selection"] as const;
export type ComponentPart = (typeof COMPONENT_PARTS)[number];
const DEFAULT_PARTS: ComponentPart[] = ["overview", "usage", "accessibility", "html"];
const PART_LABEL: Record<ComponentPart, string> = {
  overview: "概要",
  usage: "使い方",
  accessibility: "アクセシビリティ",
  html: "HTML",
  css: "CSS",
  js: "JavaScript",
  react: "React",
  spec: "属性とクラス（CSS から抽出）",
  selection: "ほかの部品との使い分け（概要から抜粋）",
};
/** 概要ページのうち、部品を選ぶときに読む節の見出し */
const SELECTION_HEADINGS = ["注意が必要なケース", "関連コンポーネント"];

/** Markdown から、見出しが names のどれかの h2 の節（次の h2 の手前まで）を抜き出す */
function pickSections(md: string, names: string[]): string {
  return md
    .split(/^(?=## )/m)
    .filter((sec) => names.includes(/^## (.*)/.exec(sec)?.[1].trim() ?? ""))
    .map((sec) => sec.trim())
    .join("\n\n");
}
const REACT_NOTE = "React 版は Tailwind CSS と `@digital-go-jp/tailwind-theme-plugin` が前提です。設定と対応する版は `get_setup(target: \"react\")` で取れます。";
const STORIES_NOTE =
  "React 版には、このコンポーネントの共通部品（.tsx）がありません。Storybook の作例（*.stories.tsx）を載せます。";
const EXAMPLE_NOTE =
  "作例は `<body>` の中身と `<head>` の `<script>` だけを載せています。`<head>` で読み込むファイルは「読み込むファイル」にまとめています。" +
  "作例の中のパス（`../calendar/calendar.js` など）は、元のリポジトリの `src/components/<名前>/` からの相対パスです。写した先の置き場所に合わせて直してください。";
const UNTYPED_NOTE = (n: number) =>
  `この作例の \`<button>\` のうち ${n} 個には type 属性がありません。form の中に置くと送信ボタンとして動くので、送信に使わないものには \`type="button"\` を付けてください。`;
const isStoriesCss = (f: string) => f.endsWith(".stories.css");
const STACKING_NOTE =
  "この CSS は擬似要素（::before / ::after）に `z-index: -1` を使っています。背景色のある親の中に置くと親の背景に隠れるので、親に `isolation: isolate` を付けて重なりの文脈を作ってください。";

/** ::before / ::after のルールに z-index: -1 があるか */
function hidesBehindParent(css: string): boolean {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
  return [...stripped.matchAll(/([^{};]+)\{([^{}]*)\}/g)].some(
    ([, selector, decls]) => /::?(before|after)\b/.test(selector) && /(^|;)\s*z-index\s*:\s*-1\s*(;|$|!)/.test(decls.trim()),
  );
}
/** 省いたものの一覧などのために残しておく文字数 */
const RESERVE = 2500;
const BUDGET = MAX_CHARS - RESERVE;

const siteSource = (p: PageDoc): Source => ({ kind: "site", title: p.title, url: p.url });
const stripTitle = (md: string) => md.replace(/^# .*\n+/, "").trim();
const fence = (lang: string, code: string) => `\`\`\`${lang}\n${code.trimEnd()}\n\`\`\``;
const quote = (v: string) => JSON.stringify(v);

function topSource(s: SnapshotStore): Source {
  const top = s.getPage("index");
  return { kind: "site", title: top?.title ?? "デジタル庁デザインシステムβ版", url: SITE_BASE };
}

function fileSource(s: SnapshotStore, kind: RepoKind, dir: string, file: string): Source {
  return { kind: "github", repo: kind, path: `src/components/${dir}/${file}`, sha: s.repos[kind].sha };
}

function findComponent(s: SnapshotStore, name: string): ComponentEntry | undefined {
  const q = normalizeName(name.replace(/（概要）\s*$/, ""));
  const exact = s.components.find((c) =>
    [c.slug, c.nameJa, c.htmlDir, c.reactDir].some((v) => v !== undefined && normalizeName(v) === q),
  );
  if (exact) return exact;
  const byPart = s.components.filter((c) => c.nameJa.split(/[／/]/).some((p) => normalizeName(p) === q));
  return byPart.length === 1 ? byPart[0] : undefined;
}

export function listComponents(s: SnapshotStore, _a: Record<string, never>, now: Date): string {
  const mark = (b: boolean) => (b ? "○" : "−");
  const rows = s.components.map(
    (c) =>
      `| ${c.slug} | ${c.nameJa} | ${c.summary} | ${mark(!!c.pages.overview)} | ${mark(!!c.htmlDir)} | ${
        c.reactDir && !hasReactComponent(repoFiles(s, "react", c.reactDir)) ? "作例のみ" : mark(!!c.reactDir)
      } |`,
  );
  const body = [
    `# コンポーネント一覧（${s.components.length} 件）`,
    "",
    "| slug | 名前 | 概要 | ガイドライン | HTML | React |",
    "| --- | --- | --- | --- | --- | --- |",
    ...rows,
  ].join("\n");
  return finalize(body, [topSource(s)], s.manifest, now);
}

// ---- 文字数の上限に合わせて組み立てる ----

type Item = { kind: "fixed"; text: string } | Content;
interface Content {
  kind: "content";
  heading?: string;
  /** 空ならコードブロックにしない */
  lang: string;
  body: string;
  sources: Source[];
  /** 省いたときの一覧に出す名前 */
  label: string;
  /** これだけを取る呼び出し方 */
  hint: string;
  /** キャッシュ内のファイル */
  local?: string;
  /** body の 1 行目が元の何行目か（from_line で途中から返すとき） */
  firstLine?: number;
  /** 元の行数 */
  totalLines?: number;
  /** n 行目からの続きを取る呼び出し方 */
  more?: (n: number) => string;
  /** 見出しと本文の間に入れる注意書き */
  note?: string;
  /** 上限を超えるとき、小さいものから先に残す。ガイドラインの本文は 1、コードは 0 */
  priority?: number;
}

const fixed = (text: string): Item => ({ kind: "fixed", text });
const OMITTED_NOTE = "（文字数の上限のため省きました。末尾の「省いた内容」を参照してください）";

function render(c: Content, body = c.body): string {
  return [c.heading, c.note, c.lang ? fence(c.lang, body) : body.trim()].filter(Boolean).join("\n\n");
}

/** from_line で途中から返したものが最後まで入ったときの一文 */
const endNote = (c: Content) => (c.firstLine !== undefined ? `\n\n（${c.totalLines} 行目まで。ファイルの終わりです）` : "");

/** 行の境目で room 文字に収まるように切る。1 行も入らなければ undefined */
function cutToFit(c: Content, room: number): string | undefined {
  const lines = c.body.split("\n");
  const from = c.firstLine ?? 1;
  const total = c.totalLines ?? lines.length + from - 1;
  const note = (k: number) => {
    const last = from + k - 1;
    return (
      `（文字数の上限のため、全 ${total} 行のうち ${from === 1 ? "" : `${from} 行目から`}${last} 行目までです。` +
      (c.more ? `続きは \`${c.more(last + 1)}\` で取れます。` : "") +
      (c.local ? `全体はキャッシュの ${c.local} にあります。` : "") +
      "）"
    );
  };
  let size = render(c, "").length + 2 + note(lines.length).length;
  let k = 0;
  while (k < lines.length && size + lines[k].length + 1 <= room) size += lines[k++].length + 1;
  // コードブロックの末尾の空行は落ちるので、空行で切らずに続きへ回す
  while (k > 0 && lines[k - 1].trim() === "") k--;
  if (k === 0) return undefined;
  return `${render(c, lines.slice(0, k).join("\n"))}\n\n${note(k)}`;
}

function assemble(items: Item[]): { body: string; sources: Source[] } {
  const out: string[] = [];
  const sources: Source[] = [];
  const omitted: Content[] = [];
  let used = items.reduce((n, it) => n + (it.kind === "fixed" ? it.text.length + 2 : 0), 0);
  let included = false;
  // 残すかどうかは priority の小さい順に決め、並びは元の順にする
  const decided = new Map<Content, string | undefined>();
  const contents = items.filter((it): it is Content => it.kind === "content");
  const order = contents.map((c, i) => ({ c, i })).sort((a, b) => (a.c.priority ?? 0) - (b.c.priority ?? 0) || a.i - b.i);
  for (const { c: it } of order) {
    const text = render(it) + endNote(it);
    const cut = included || used + text.length + 2 <= BUDGET ? undefined : cutToFit(it, BUDGET - used - 2);
    if (used + text.length + 2 <= BUDGET || cut) {
      const t = cut ?? text;
      decided.set(it, t);
      used += t.length + 2;
      included = true;
      continue;
    }
    // 見出しのないもの（ガイドラインの本文）は、節が空にならないように省いたことを書く
    if (!it.heading) used += OMITTED_NOTE.length + 2;
    decided.set(it, undefined);
  }
  for (const it of items) {
    if (it.kind === "fixed") {
      out.push(it.text);
      continue;
    }
    const t = decided.get(it);
    if (t !== undefined) {
      out.push(t);
      sources.push(...it.sources);
      continue;
    }
    if (!it.heading) out.push(OMITTED_NOTE);
    omitted.push(it);
  }
  if (omitted.length) {
    const dirs = [...new Set(omitted.flatMap((o) => (o.local ? [path.dirname(o.local)] : [])))];
    out.push(
      [
        "## 省いた内容",
        "",
        `文字数の上限（${MAX_CHARS} 文字）に収まらないため、次のものを省きました。それぞれ次の呼び出しで取れます。`,
        "",
        ...omitted.map((o) => `- ${o.label}: \`${o.hint}\``),
        ...(dirs.length ? ["", `キャッシュ内の場所: ${dirs.join("、")}`] : []),
      ].join("\n"),
    );
  }
  return { body: out.join("\n\n"), sources };
}

// ---- get_component ----

function repoFiles(s: SnapshotStore, kind: RepoKind, dir: string | undefined): ComponentFile[] {
  return (dir ? s.repos[kind].components.find((c) => c.dir === dir)?.files : undefined) ?? [];
}

const isReactStory = (f: string) => f.endsWith(".stories.tsx");
const isReactTest = (f: string) => /\.test\.tsx?$/.test(f);

/** 作例とテスト以外の .tsx があるか */
function hasReactComponent(files: ComponentFile[]): boolean {
  return files.some((f) => f.path.endsWith(".tsx") && !isReactStory(f.path) && !isReactTest(f.path));
}

/** 本体、ほかの .tsx、フックなどの .ts、index.ts、仕様、作例の順 */
function reactRank(dir: string, f: string): number {
  if (f === `${dir}.tsx`) return 0;
  if (isReactStory(f)) return 5;
  if (f.endsWith(".md")) return 4;
  if (path.posix.basename(f) === "index.ts") return 3;
  return f.endsWith(".tsx") ? 1 : 2;
}

/** import しているほかの部品のディレクトリ名 */
function reactImports(dir: string, files: ComponentFile[]): string[] {
  const out = new Set<string>();
  for (const f of files) {
    if (!/\.tsx?$/.test(f.path)) continue;
    for (const [, spec] of f.content.matchAll(/\bfrom\s+['"](\.{1,2}\/[^'"]+)['"]/g)) {
      const [top] = path.posix.normalize(path.posix.join(dir, path.posix.dirname(f.path), spec)).split("/");
      if (top !== dir && top !== "..") out.add(top);
    }
  }
  return [...out].sort((a, b) => a.localeCompare(b));
}

/** file 引数に渡す名前。React 版のファイルで HTML 版にも同じ名前があるときは、ディレクトリ名を付ける */
function fileArg(s: SnapshotStore, c: ComponentEntry, kind: RepoKind, file: string): string {
  const clash = kind === "react" && repoFiles(s, "html", c.htmlDir).some((f) => f.path === file);
  return clash ? `${c.reactDir}/${file}` : file;
}

function langOf(file: string): string {
  if (file.endsWith(".md")) return "";
  const ext = file.split(".").pop()!;
  return ext === "ts" ? "tsx" : ext;
}

function notFoundIn(kind: string, input: string, names: string[]): string {
  const close = suggest(input, names);
  return `${kind}「${input}」は見つかりませんでした。${close.length ? `候補: ${close.join(", ")}` : `このコンポーネントの${kind}: ${names.join(", ")}`}`;
}

function formatDeps(s: SnapshotStore, c: ComponentEntry, deps: CollectedDep[], total: number): string {
  const lines = ["## 読み込むファイル", "", "HTML 版の作例が読み込むファイルです。上から順に読み込みます。", ""];
  for (const d of deps) {
    let line: string;
    if (d.kind === "font") line = `- フォント: ${d.target}`;
    else if (/^([a-z][a-z0-9+.-]*:|\/\/)/i.test(d.target)) line = `- ${d.target}（外部の${d.kind === "css" ? "スタイルシート" : "スクリプト"}）`;
    else if (!d.target.includes("/")) {
      line =
        d.target === "global.css"
          ? "- global.css: 共通の土台。tokens.css の後に読み込みます（`get_setup` で取得）"
          : `- ${d.target}`;
    } else {
      const [dir, ...rest] = d.target.split("/");
      const part = d.kind === "css" ? "css" : "js";
      const what = d.kind === "css" ? "CSS" : "JavaScript";
      if (isStoriesCss(d.target)) line = `- ${dir === c.htmlDir ? rest.join("/") : d.target}: Storybook の表示用の CSS です。写す必要はありません`;
      else if (dir === c.htmlDir) line = `- ${rest.join("/")}: このコンポーネントの ${what}（\`parts: ["${part}"]\`）`;
      else {
        const owner = s.components.find((x) => x.htmlDir === dir);
        line = `- ${d.target}: ${owner ? `\`get_component(${quote(owner.slug)}, parts: ["${part}"])\`` : "（スナップショットにありません）"}`;
      }
    }
    if (d.usedBy.length < total) {
      const names = d.usedBy.slice(0, 3).join(", ");
      line += `（使う作例: ${names}${d.usedBy.length > 3 ? ` ほか ${d.usedBy.length - 3} 件` : ""}）`;
    }
    lines.push(line);
  }
  return lines.join("\n");
}

const exampleName = (file: string) => file.replace(/\.html$/, "");

const MD_LINK = /(!?)\[([^\]]*)\]\(([^)\s]+)\)/g;

/** HTML 版の .md の中のリンクを、MCP の呼び出しか、ただの文字に置き換える。外部のリンクと画像はそのまま */
function rewriteDocLinks(s: SnapshotStore, c: ComponentEntry, md: string): string {
  const isStory = (href: string) => href.includes("?path=") || href.includes(".stories.");
  // Storybook へのリンクだけの行は、文字にすると単語だけが浮くので行ごと消す
  const kept = md
    .split("\n")
    .filter((line) => {
      const m = /^\[[^\]]*\]\(([^)\s]+)\)$/.exec(line.trim().replace(/^[-*]\s+/, ""));
      return !(m && isStory(m[1]));
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n");
  return kept.replace(MD_LINK, (whole, bang: string, text: string, href: string) => {
    if (bang || /^([a-z][a-z0-9+.-]*:|\/\/|#)/i.test(href)) return whole;
    if (isStory(href)) return text;
    const p = path.posix.normalize(path.posix.join("src/components", c.htmlDir!, href.split(/[?#]/)[0]));
    const m = /^src\/components\/([^/]+)\/(.+)$/.exec(p);
    if (!m) return text;
    const owner = s.components.find((x) => x.htmlDir === m[1]);
    if (!owner || !repoFiles(s, "html", m[1]).some((f) => f.path === m[2])) return text;
    if (owner === c && m[2].endsWith(".html")) return `${text}（\`example: ${quote(exampleName(m[2]))}\`）`;
    return `${text}（\`get_component(${quote(owner.slug)}, file: ${quote(m[2])})\`）`;
  });
}

/** .md の中で最初にリンクされている、このコンポーネントの作例 */
function linkedExamples(mds: ComponentFile[]): string[] {
  return mds.flatMap((f) => [...f.content.matchAll(/\]\(\.\/([^)/?#\s]+\.html)/g)].map((m) => m[1]));
}

const CALL_GUIDE = [
  "## ほかの取り方",
  "",
  '- `parts: ["css"]`、`parts: ["js"]`、`parts: ["react"]`: HTML 版の CSS・JavaScript、React 版のコード',
  '- `parts: ["spec"]`: CSS から抜き出した data-* 属性の値とクラスの一覧',
  '- `parts: ["selection"]`: ほかの部品との使い分けを書いた節だけ',
  '- `example: "名前"`: HTML 版の作例 1 つ（`"all"` ですべて）',
  '- `file: "ファイル名"`: ファイル 1 つ。長くて切れたときは `from_line` で続きから取れます',
].join("\n");

/** from_line 行目からにする。範囲外なら理由の文を返す */
function fromLine(c: Content, n: number | undefined): Content | string {
  if (n === undefined || n === 1) return c;
  const lines = c.body.split("\n");
  if (!Number.isInteger(n) || n < 1 || n > lines.length) return `${n} 行目はありません（全 ${lines.length} 行）。`;
  return {
    ...c,
    heading: `${c.heading ?? ""}（${n} 行目から）`,
    body: lines.slice(n - 1).join("\n"),
    firstLine: n,
    totalLines: lines.length,
  };
}

const LOCAL_GUIDE = "guidance/local-design-system";

/** コンポーネントが見つからなかったときの案内 */
function nextSteps(s: SnapshotStore): string {
  return (
    "名前の一覧は `list_components`、説明からの検索は `search` で取れます。" +
    (s.getPage(LOCAL_GUIDE) ? `DADS にない部品を足すときは \`get_page(${quote(LOCAL_GUIDE)})\` を見てください。` : "")
  );
}

export function getComponent(
  s: SnapshotStore,
  a: { name: string; parts?: ComponentPart[]; example?: string; file?: string; from_line?: number },
  now: Date,
): string {
  const c = findComponent(s, a.name);
  if (!c) {
    const cands = s.components.flatMap((x) => [x.slug, x.nameJa, ...x.nameJa.split(/[／/]/)]);
    return finalize(`${notFound("コンポーネント", a.name, cands)}\n\n${nextSteps(s)}`, [topSource(s)], s.manifest, now);
  }
  const header = fixed([`# ${c.nameJa}（${c.slug}）`, "", c.summary].join("\n").trimEnd());
  const htmlFiles = repoFiles(s, "html", c.htmlDir);
  const reactFiles = repoFiles(s, "react", c.reactDir);
  const fileContent = (kind: RepoKind, dir: string, f: ComponentFile, heading: string, lang = langOf(f.path)): Content => ({
    kind: "content",
    heading,
    lang,
    body: f.content.replace(/\r?\n$/, ""),
    sources: [fileSource(s, kind, dir, f.path)],
    label: kind === "react" ? `React 版 ${f.path}` : f.path,
    hint: `get_component(${quote(c.slug)}, file: ${quote(fileArg(s, c, kind, f.path))})`,
    local: s.localPath(kind, dir, f.path),
    more: (n) => `get_component(${quote(c.slug)}, file: ${quote(fileArg(s, c, kind, f.path))}, from_line: ${n})`,
    ...(f.path.endsWith(".css") && hidesBehindParent(f.content) ? { note: STACKING_NOTE } : {}),
  });
  const done = (items: Item[]) => {
    const { body, sources } = assemble(items);
    // 見出しの概要はガイドラインの概要ページから取っている
    const overview = c.pages.overview ? s.getPage(c.pages.overview) : undefined;
    return finalize(body, [...(overview ? [siteSource(overview)] : []), ...sources], s.manifest, now, "`parts` を絞って再実行してください。");
  };

  const fail = (msg: string) => finalize(msg, [topSource(s)], s.manifest, now);
  const single = !!a.example?.trim() && a.example.trim() !== "all";
  if (a.from_line !== undefined && !a.file && !single) return fail("`from_line` は `file` か、`example`（all 以外）と一緒に指定してください。");

  if (a.file) {
    const want = a.file.trim();
    // "Button/button.css" のようにディレクトリ名を付けると、同じ名前のファイルをどちらの版から取るか選べる
    const find = (files: ComponentFile[], dir: string | undefined) => files.find((f) => f.path === want || `${dir}/${f.path}` === want);
    const html = find(htmlFiles, c.htmlDir);
    const react = html ? undefined : find(reactFiles, c.reactDir);
    if (!html && !react) {
      const names = [...htmlFiles, ...reactFiles].map((f) => f.path);
      return finalize(notFoundIn("ファイル", want, names), [topSource(s)], s.manifest, now);
    }
    const kind: RepoKind = html ? "html" : "react";
    const dir = (html ? c.htmlDir : c.reactDir)!;
    const base = fileContent(kind, dir, (html ?? react)!, `## ${kind === "html" ? "HTML 版" : "React 版"} ${want}`);
    const item = fromLine(html && want.endsWith(".md") ? { ...base, body: rewriteDocLinks(s, c, base.body) } : base, a.from_line);
    if (typeof item === "string") return fail(item);
    const twin = html && html.path === want ? reactFiles.find((f) => f.path === want) : undefined;
    const twinNote = twin
      ? [fixed(`React 版にも同じ名前のファイルがあります: \`get_component(${quote(c.slug)}, file: ${quote(fileArg(s, c, "react", want))})\``)]
      : [];
    return done([header, ...twinNote, item]);
  }

  const parsed = htmlFiles.filter((f) => f.path.endsWith(".html")).map((f) => parseExample(c.htmlDir!, f.path, f.content));
  const byFile = new Map(parsed.map((p) => [p.file, p]));
  const mds = htmlFiles.filter((f) => f.path.endsWith(".md"));
  const repFile = pickRepresentative(parsed.map((p) => p.file), linkedExamples(mds));
  const rep = repFile ? byFile.get(repFile) : undefined;
  const ex = a.example?.trim();
  let selected: ParsedExample[] = rep ? [rep] : [];
  if (ex) {
    if (!c.htmlDir) return finalize(`${c.nameJa}（${c.slug}）には HTML 版がありません。`, [topSource(s)], s.manifest, now);
    if (ex === "all") selected = rep ? [rep, ...parsed.filter((p) => p !== rep)] : parsed;
    else {
      const hit = byFile.get(ex.endsWith(".html") ? ex : `${ex}.html`);
      if (!hit) return finalize(notFoundIn("作例", ex, parsed.map((p) => exampleName(p.file))), [topSource(s)], s.manifest, now);
      selected = [hit];
    }
  }
  const parts: ComponentPart[] = a.parts?.length ? [...new Set(a.parts)] : ex ? ["html"] : DEFAULT_PARTS;
  if (ex && !parts.includes("html")) parts.push("html");

  const items: Item[] = [header];
  const depsFrom = single ? selected : parsed;
  const deps = collectDeps(depsFrom);
  const noHtml = parts.every((p) => p === "react" || p === "selection");
  if (!c.pages.overview) {
    const topics = [...foundationTopics(s).keys()].filter((t) => t.split("-").includes(c.slug));
    if (topics.length) {
      items.push(
        fixed(`このコンポーネントのガイドラインページはありません。名前の近い基本ルール: ${topics.map((t) => `\`get_foundation(${quote(t)})\``).join("、")}`),
      );
    }
  }
  if (deps.length && !noHtml) items.push(fixed(formatDeps(s, c, deps, depsFrom.length)));

  for (const part of parts) {
    items.push(fixed(`## ${PART_LABEL[part]}`));
    const before = items.length;
    if (part === "selection") {
      const p = c.pages.overview ? s.getPage(c.pages.overview) : undefined;
      const body = p ? pickSections(p.markdown, SELECTION_HEADINGS) : "";
      if (p && body) {
        items.push({
          kind: "content",
          lang: "",
          body,
          sources: [siteSource(p)],
          label: PART_LABEL.selection,
          priority: 1,
          hint: `get_component(${quote(c.slug)}, parts: ["selection"])`,
          local: pageFile(s.root, p.path),
        });
      }
    } else if (part === "overview" || part === "usage" || part === "accessibility") {
      const p = c.pages[part] ? s.getPage(c.pages[part]!) : undefined;
      if (p) {
        items.push({
          kind: "content",
          lang: "",
          body: stripTitle(p.markdown),
          sources: [siteSource(p)],
          label: `${PART_LABEL[part]}（ガイドライン）`,
          priority: 1,
          hint: `get_component(${quote(c.slug)}, parts: ["${part}"])`,
          local: pageFile(s.root, p.path),
        });
      }
    } else if (part === "html" && c.htmlDir) {
      const dir = c.htmlDir;
      if (!single) {
        for (const f of mds) items.push({ ...fileContent("html", dir, f, `### ${f.path}`), body: rewriteDocLinks(s, c, f.content), priority: 1 });
      }
      if (selected.length) items.push(fixed(EXAMPLE_NOTE));
      for (const e of selected) {
        const name = quote(exampleName(e.file));
        const item = fromLine(
          {
            kind: "content",
            heading: `### ${e.file}${e.title ? `: ${e.title}` : ""}`,
            lang: "html",
            body: e.snippet,
            sources: [fileSource(s, "html", dir, e.file)],
            label: e.file,
            hint: `get_component(${quote(c.slug)}, parts: ["html"], example: ${name})`,
            local: s.localPath("html", dir, e.file),
            more: (n) => `get_component(${quote(c.slug)}, example: ${name}, from_line: ${n})`,
            ...(e.untypedButtons ? { note: UNTYPED_NOTE(e.untypedButtons) } : {}),
          },
          single ? a.from_line : undefined,
        );
        if (typeof item === "string") return fail(item);
        items.push(item);
      }
      const others = ex ? [] : parsed.filter((p) => p !== rep);
      if (others.length) {
        items.push(
          fixed(
            [
              "### ほかの作例",
              "",
              "`example` に名前を指定すると、その作例を取れます。`example: \"all\"` ですべてを返します。",
              "",
              ...others.map((p) => `- ${p.file}${p.title ? `: ${p.title}` : ""}（\`example: ${quote(exampleName(p.file))}\`）`),
            ].join("\n"),
          ),
        );
      }
    } else if ((part === "css" || part === "js") && c.htmlDir) {
      for (const f of htmlFiles.filter((f) => f.path.endsWith(`.${part}`) && !isStoriesCss(f.path))) {
        items.push(fileContent("html", c.htmlDir, f, `### ${f.path}`));
      }
    } else if (part === "spec" && c.htmlDir) {
      const css = htmlFiles.filter((f) => f.path.endsWith(".css") && !isStoriesCss(f.path));
      if (css.length) {
        items.push({
          kind: "content",
          lang: "",
          body: formatSpec(extractSpec(css.map((f) => f.content), parsed.map((p) => p.snippet))),
          sources: css.map((f) => fileSource(s, "html", c.htmlDir!, f.path)),
          label: PART_LABEL.spec,
          hint: `get_component(${quote(c.slug)}, parts: ["spec"])`,
        });
      }
    } else if (part === "react" && c.reactDir) {
      const code = reactFiles.filter((f) => /\.(tsx|ts|css|md)$/.test(f.path) && !/^export\s*\{\s*\};?$/.test(f.content.trim()));
      const dir = c.reactDir;
      const hasComponent = hasReactComponent(code);
      const tests = code.filter((f) => isReactTest(f.path));
      const files = code
        .filter((f) => !isReactTest(f.path) && !(hasComponent && isReactStory(f.path)))
        .sort((x, y) => reactRank(dir, x.path) - reactRank(dir, y.path) || x.path.localeCompare(y.path));
      if (files.length) items.push(fixed(hasComponent ? REACT_NOTE : `${REACT_NOTE}\n\n${STORIES_NOTE}`));
      const uses = reactImports(dir, files);
      if (uses.length) {
        items.push(
          fixed(
            [
              "### 使っているほかの部品",
              "",
              ...uses.map((u) => {
                const owner = s.components.find((x) => x.reactDir === u);
                return owner ? `- ${u}: \`get_component(${quote(owner.slug)}, parts: ["react"])\`` : `- ${u}（スナップショットにありません）`;
              }),
            ].join("\n"),
          ),
        );
      }
      for (const f of files) {
        items.push({ ...fileContent("react", dir, f, `### ${f.path}`), ...(f.path.endsWith(".md") ? { priority: 1 } : {}) });
      }
      if (tests.length) {
        items.push(
          fixed(`テスト（本文は省いています）: ${tests.map((f) => `\`get_component(${quote(c.slug)}, file: ${quote(f.path)})\``).join("、")}`),
        );
      }
    }
    if (items.length === before) items.push(fixed(`（${part} はありません）${part === "accessibility" ? sharedCriteria(s) : ""}`));
  }
  if (!a.parts?.length && !ex) items.push(fixed(CALL_GUIDE));
  return done(items);
}

// ---- foundations ----

function foundationTopics(s: SnapshotStore): Map<string, PageDoc[]> {
  const topics = new Map<string, PageDoc[]>();
  for (const p of s.listPages("foundations/")) {
    const [, topic] = p.path.split("/");
    if (!topics.has(topic)) topics.set(topic, []);
    topics.get(topic)!.push(p);
  }
  return topics;
}

/** 部品ごとのアクセシビリティのページがないときに案内する、基本ルールのページ */
function sharedCriteria(s: SnapshotStore): string {
  const topics = [...foundationTopics(s)]
    .filter(([topic, pages]) => pages.some((p) => p.path === `foundations/${topic}/accessibility`))
    .map(([topic]) => `\`get_foundation(${quote(topic)}, subpage: "accessibility")\``);
  return topics.length ? `共通の基準は次のページにあります: ${topics.join("、")}` : "";
}

export function listFoundations(s: SnapshotStore, _a: Record<string, never>, now: Date): string {
  const lines = ["# 基本ルール（foundations）一覧", ""];
  for (const [topic, pages] of foundationTopics(s)) {
    const main = pages.find((p) => p.path === `foundations/${topic}`);
    const subs = pages.filter((p) => p !== main).map((p) => p.path.split("/").slice(2).join("/"));
    lines.push(`- ${topic}: ${main?.title ?? topic}${subs.length ? `（サブページ: ${subs.join(", ")}）` : ""}`);
  }
  return finalize(lines.join("\n"), [topSource(s)], s.manifest, now);
}

export function getFoundation(s: SnapshotStore, a: { topic: string; subpage?: string }, now: Date): string {
  const topic = a.topic.trim().toLowerCase();
  const sub = a.subpage?.trim().toLowerCase().replace(/^\/+|\/+$/g, "");
  const p = s.getPage(sub ? `foundations/${topic}/${sub}` : `foundations/${topic}`);
  if (!p) {
    const topics = foundationTopics(s);
    const cands = sub && topics.has(topic)
      ? topics.get(topic)!.map((x) => x.path.split("/").slice(2).join("/")).filter(Boolean)
      : [...topics.keys()];
    return finalize(notFound("基本ルール", sub ? `${topic}/${sub}` : topic, cands), [topSource(s)], s.manifest, now);
  }
  return finalize(p.markdown, [siteSource(p)], s.manifest, now);
}

// ---- tokens と共通の土台 ----

function globalCss(s: SnapshotStore): { file: ComponentFile; analysis: GlobalCssAnalysis; source: Source } | undefined {
  const file = s.repos.html.shared.find((f) => f.path === "global.css");
  if (!file) return undefined;
  return {
    file,
    analysis: analyzeGlobalCss(file.content, s.tokens.css),
    source: { kind: "github", repo: "html", path: "src/global.css", sha: s.repos.html.sha },
  };
}

const tokensLink = (version: string) =>
  `<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@digital-go-jp/design-tokens@${version}/dist/tokens.css">`;

export function getTokens(s: SnapshotStore, a: { category?: string; format?: "css" | "json" }, now: Date): string {
  const tokenSrc: Source = { kind: "tokens", version: s.tokens.version };
  const category = a.category?.trim().toLowerCase() || undefined;
  if (category === "spacing") {
    return finalize(
      "余白（spacing）のトークンはありません。`get_foundation` で topic `spacing` を参照してください。",
      [tokenSrc],
      s.manifest,
      now,
    );
  }
  if (category && !TOKEN_CATEGORIES.includes(category as TokenCategory)) {
    return finalize(notFound("トークンのカテゴリ", category, TOKEN_CATEGORIES), [tokenSrc], s.manifest, now);
  }
  const format = a.format ?? "css";
  const selected = selectTokens(s.tokens, category as TokenCategory | undefined, format);
  const withRatio = format === "css" && (!category || category === "color");
  const body = [
    `# デザイントークン（${category ?? "すべて"}）`,
    "",
    ...(withRatio
      ? ["色の行のコメントは、白（#ffffff）と黒（#000000）に対するコントラスト比を dads-mcp が WCAG 2 の式で計算したものです。", ""]
      : []),
    fence(format, withRatio ? annotateContrast(selected, s.tokens.css) : selected),
    "",
    tokenUsage(s.tokens.version),
  ];
  const g = globalCss(s);
  if (g) {
    body.push(
      "",
      "### global.css との関係",
      "",
      `HTML 版の作例が読み込む global.css の \`:root\` にあるのは ${familyList(g.analysis.rootFamilies)} だけです。` +
        (g.analysis.tokensOnlyFamilies.length
          ? `${familyList(g.analysis.tokensOnlyFamilies)} は tokens.css にしかないため、使うときは tokens.css を global.css より先に読み込んでください。`
          : "") +
        "読み込む順番は `get_setup` にあります。",
    );
  }
  return finalize(body.join("\n"), [tokenSrc], s.manifest, now);
}

const REACT_PACKAGES = ["react", "react-dom", "tailwindcss", THEME_PLUGIN, "@digital-go-jp/design-tokens"];

const POSTCSS_NOTE =
  "Tailwind CSS v3 は、この設定を通して PostCSS のプラグインとして動きます。設定がないと、Vite ではビルドが成功しても `@tailwind` と `@apply` が残り、クラスが生成されません。";

const majorOf = (range: string | undefined) => /\d+/.exec(range ?? "")?.[0];

/** React 版リポジトリの package.json にあるパッケージと版の指定 */
function reactRanges(s: SnapshotStore): Record<string, string | undefined> {
  const text = s.repos.react.shared.find((f) => f.path === "package.json")?.content ?? "{}";
  const pkg = JSON.parse(text) as Partial<Record<"dependencies" | "devDependencies", Record<string, string>>>;
  return { ...pkg.devDependencies, ...pkg.dependencies };
}

/** npm の最新のプラグインと React 版リポジトリの指定で、メジャーバージョンが違うか */
function pluginDiffers(s: SnapshotStore): boolean {
  const range = reactRanges(s)[THEME_PLUGIN];
  return s.themePlugin !== undefined && range !== undefined && majorOf(range) !== majorOf(s.themePlugin.version);
}

function reactSetup(s: SnapshotStore, now: Date): string {
  const shared = s.repos.react.shared;
  const source = (name: string): Source => ({ kind: "github", repo: "react", path: SHARED.react[name], sha: s.repos.react.sha });
  const plugin = s.themePlugin;
  const items: Item[] = [
    fixed("# React 版コンポーネントの共通の土台\n\nReact 版は npm のパッケージではなく、ソースコードを写して使います。設定と手順は、React 版リポジトリとプラグインの文書からの引用です。ビルドツール（Vite など）と TypeScript の設定は含みません。"),
  ];
  const pkgFile = shared.find((f) => f.path === "package.json");
  const used = configPackages(shared);
  const all = reactRanges(s);
  const pluginRange = all[THEME_PLUGIN];
  if (pkgFile) {
    const rows = [...new Set([...REACT_PACKAGES, ...used])].filter((n) => all[n]).map((n) => `| ${n} | ${all[n]} |`);
    items.push({
      kind: "content",
      heading: "## React 版リポジトリが使っている版",
      lang: "",
      body: ["| パッケージ | package.json の指定 |", "| --- | --- |", ...rows].join("\n"),
      sources: [source("package.json")],
      label: "package.json",
      hint: 'get_setup(target: "react")',
      local: s.sharedPath("react", "package.json"),
    });
  }
  const steps = shared.find((f) => f.path === "getting-started.mdx")?.content;
  if (steps !== undefined) {
    const installed = installedInSteps(steps);
    const extra = used.filter((n) => !installed.has(n)).map((n) => quote(all[n] ? `${n}@${all[n]}` : n));
    if (extra.length) {
      items.push(
        fixed(
          `下に載せた設定ファイルと全体 CSS は、導入手順の npm install に出てこないパッケージも使います。プロジェクトになければ入れてください: \`npm install ${extra.join(" ")}\``,
        ),
      );
    }
  }
  const differs = plugin !== undefined && pluginDiffers(s);
  if (plugin) {
    items.push(
      fixed(
        `npm の ${THEME_PLUGIN} の最新は ${plugin.version} です（対応する tailwindcss: ${plugin.peer || "記載なし"}）。` +
          (differs
            ? `React 版リポジトリの指定（${pluginRange}）とはメジャーバージョンが違います。最新を使うときは、なくなったクラスがないかをプラグインの移行ガイド（MIGRATION.md）で確かめてください${plugin.migration ? "（下に載せています）" : ""}。`
            : ""),
      ),
    );
  }
  const add = (name: string, heading: string, lang: string, body: (text: string) => string = (t) => t) => {
    const f = shared.find((x) => x.path === name);
    if (!f) return;
    items.push({
      kind: "content",
      heading,
      lang,
      body: body(f.content).replace(/\r?\n$/, ""),
      sources: [source(name)],
      label: name,
      hint: 'get_setup(target: "react")',
      local: s.sharedPath("react", name),
    });
  };
  add("getting-started.mdx", "## 導入手順（React 版リポジトリ）", "", plainMdx);
  add("tailwind.config.js", "## React 版リポジトリの tailwind.config.js", "js");
  add("postcss.config.js", `## React 版リポジトリの postcss.config.js\n\n${POSTCSS_NOTE}`, "js");
  add("globals.css", `## React 版リポジトリの全体 CSS（${SHARED.react["globals.css"]}。Storybook で読み込んでいるもの）`, "css");
  const addPlugin = (file: string, body: string | undefined) => {
    if (!plugin || !body) return;
    items.push({
      kind: "content",
      heading: `## ${THEME_PLUGIN} の ${file}`,
      lang: "",
      body,
      sources: [{ kind: "themePlugin", version: plugin.version }],
      label: `${THEME_PLUGIN} の ${file}`,
      hint: 'get_setup(target: "react")',
    });
  };
  addPlugin("README", plugin?.readme);
  if (differs) addPlugin("MIGRATION.md", plugin.migration);
  add("using-with-react-v18.md", "## React 18 で使うとき（React 版リポジトリ）", "");
  if (items.length === 1) items.push(fixed(`スナップショットに React 版の設定がありません。\`${UPDATE_COMMAND}\` で取り直してください。`));
  const { body, sources } = assemble(items);
  return finalize(body, sources, s.manifest, now);
}

export function getSetup(
  s: SnapshotStore,
  a: { target?: "html" | "react"; full?: boolean; from_line?: number },
  now: Date,
): string {
  if (a.target === "react") return reactSetup(s, now);
  const tokenSrc: Source = { kind: "tokens", version: s.tokens.version };
  const g = globalCss(s);
  if (!g) {
    return finalize(
      `スナップショットに global.css がありません。\`${UPDATE_COMMAND}\` で取り直してください。`,
      [tokenSrc],
      s.manifest,
      now,
    );
  }
  const an = g.analysis;
  let fonts: string[] = [];
  for (const c of s.repos.html.components) {
    for (const f of c.files) if (f.path.endsWith(".html") && !fonts.length) fonts = fontLinkTags(f.content);
  }
  const omitRoot = !a.full && an.differing.length === 0 && an.rootFamilies.length > 0;
  const call = (n?: number) => `get_setup(${[...(omitRoot ? [] : ["full: true"]), ...(n ? [`from_line: ${n}`] : [])].join(", ")})`;
  const css: Content = {
    kind: "content",
    lang: "css",
    body: (omitRoot ? an.withoutRoot : g.file.content).replace(/\r?\n$/, ""),
    sources: [g.source],
    label: "global.css",
    hint: call(),
    local: s.sharedPath("html", "global.css"),
    more: call,
  };
  if (a.from_line !== undefined) {
    const item = fromLine({ ...css, heading: "## global.css" }, a.from_line);
    if (typeof item === "string") return finalize(item, [tokenSrc], s.manifest, now);
    const rest = assemble([item]);
    return finalize(rest.body, rest.sources, s.manifest, now);
  }
  const items: Item[] = [
    fixed(
      [
        "# HTML 版コンポーネントの共通の土台",
        "",
        'React 版の設定は `get_setup(target: "react")` で取れます。',
        "",
        "HTML 版の作例を使うときは、次の順に読み込みます。作例そのものは global.css しか読み込んでいませんが、tokens.css も読み込んでください（理由は「global.css と tokens.css」）。",
        "",
        fence(
          "html",
          [
            ...fonts,
            tokensLink(s.tokens.version),
            '<link rel="stylesheet" href="global.css">',
            "<!-- 続けて各コンポーネントの CSS。get_component の「読み込むファイル」を参照 -->",
          ].join("\n"),
        ),
        "",
        "tokens.css は npm（`npm install @digital-go-jp/design-tokens`）からも読み込めます。global.css は下に載せています。",
        "",
        "作例の JavaScript は ES Module（`<script type=\"module\">`）です。HTML を file:// で直接開くと読み込めないので、ローカルのサーバー（`npx serve` など）で開いてください。",
      ].join("\n"),
    ),
    fixed(
      [
        "## global.css と tokens.css",
        "",
        `- global.css の \`:root\` にある変数: ${familyList(an.rootFamilies) || "なし"}`,
        an.differing.length
          ? `- このうち tokens.css にないか、値が違う変数: ${an.differing.map((v) => `\`${v}\``).join("、")}`
          : "- これらの値は tokens.css と同じです",
        `- tokens.css にだけある変数: ${familyList(an.tokensOnlyFamilies) || "なし"}`,
        "- global.css だけを読み込んで、tokens.css にだけある変数を `var()` で使うと、エラーは出ずにその指定が効きません（角丸が付かないなど）",
      ].join("\n"),
    ),
  ];
  if (an.utilities.length) {
    items.push(fixed(["## global.css にあるユーティリティクラス", "", an.utilities.map((u) => `\`.${u}\``).join("、")].join("\n")));
  }
  items.push(fixed("## global.css"));
  if (omitRoot) items.push(fixed("`:root` の変数の宣言は tokens.css と同じため省きました。`full: true` で全文を返します。"));
  items.push(css);
  const { body, sources } = assemble(items);
  return finalize(body, [...sources, tokenSrc], s.manifest, now);
}

// ---- search と get_page ----

const KIND_LABEL: Record<SearchKind, string> = { guide: "ガイドライン", html: "HTML版ドキュメント", react: "React版ドキュメント" };

/** 検索語のどれかとファイル名が同じファイルと、それを返す呼び出し方 */
function fileMatches(s: SnapshotStore, query: string): string[] {
  const terms = new Set(query.normalize("NFKC").toLowerCase().split(/\s+/).filter((t) => t.includes(".")));
  if (!terms.size) return [];
  const out: string[] = [];
  for (const f of s.repos.html.shared) {
    if (terms.has(f.path.toLowerCase())) out.push(`${f.path}（HTML 版の共通ファイル）: \`get_setup()\``);
  }
  for (const f of s.repos.react.shared) {
    if (terms.has(f.path.toLowerCase())) out.push(`${f.path}（React 版の共通ファイル）: \`get_setup(target: "react")\``);
  }
  for (const kind of ["html", "react"] as const) {
    for (const comp of s.repos[kind].components) {
      const entry = s.components.find((c) => (kind === "html" ? c.htmlDir : c.reactDir) === comp.dir);
      if (!entry) continue;
      for (const f of comp.files) {
        if (terms.has(path.posix.basename(f.path).toLowerCase())) {
          out.push(`${comp.dir}/${f.path}（${kind === "html" ? "HTML 版" : "React 版"}）: \`get_component(${quote(entry.slug)}, file: ${quote(fileArg(s, entry, kind, f.path))})\``);
        }
      }
    }
  }
  return out;
}

/** get_setup(target: "react") の返答に載る、検索索引にない文書から、検索語をすべて含むものを探す */
function setupMatches(s: SnapshotStore, query: string): string[] {
  const norm = (t: string) => t.normalize("NFKC").toLowerCase();
  const terms = norm(query).split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  const files = [
    ...s.repos.react.shared.filter((f) => f.path !== "package.json" && !/\.mdx?$/.test(f.path)).map((f) => ({ name: f.path, text: f.content })),
    ...(s.themePlugin
      ? [
          { name: `${THEME_PLUGIN} の README`, text: s.themePlugin.readme },
          { name: `${THEME_PLUGIN} の MIGRATION.md`, text: pluginDiffers(s) ? s.themePlugin.migration : "" },
        ].filter((f) => f.text)
      : []),
  ];
  return files
    .filter((f) => terms.every((t) => norm(`${f.name}\n${f.text}`).includes(t)))
    .map((f) => `${f.name}（React 版の設定）: \`get_setup(target: "react")\``);
}

export function search(s: SnapshotStore, a: { query: string; limit?: number }, now: Date): string {
  const limit = Math.min(Math.max(a.limit ?? 10, 1), 50);
  const hits = searchIndex(s.search, a.query, limit);
  const files = fileMatches(s, a.query);
  const setup = setupMatches(s, a.query);
  const setupList = ["React 版の設定の中に一致があります:", "", ...setup.map((f) => `- ${f}`)];
  if (hits.length === 0 && files.length === 0) {
    const terms = [...new Set(a.query.split(/\s+/).filter(Boolean))];
    const counts = terms.map((t) => `「${t}」${searchIndex(s.search, t, Number.POSITIVE_INFINITY).length} 件`);
    const next = setup.length
      ? setupList.join("\n")
      : `${terms.length > 1 ? `語ごとの件数: ${counts.join("、")}\n\n` : ""}言い換えるか語を減らして検索するか、\`list_components\` と \`list_foundations\` の一覧から探してください。`;
    return finalize(`「${a.query}」に一致するページはありませんでした。\n\n${next}`, [topSource(s)], s.manifest, now);
  }
  const lines = [`# 「${a.query}」の検索結果（${hits.length} 件）`, ""];
  if (files.length) lines.push("同じ名前のファイル:", "", ...files.map((f) => `- ${f}`), "");
  for (const h of hits) lines.push(`- [${h.title} / ${h.heading}](${h.url})（${KIND_LABEL[h.kind]}）`, `  ${h.snippet}`);
  if (setup.length) lines.push("", ...setupList);
  const sources = hits.map((h): Source =>
    h.kind === "guide"
      ? { kind: "site", title: h.title, url: h.url }
      : h.ref
        ? fileSource(s, h.kind, h.ref.dir, h.ref.file)
        : { kind: "github", repo: h.kind, path: h.repoPath ?? "", sha: s.repos[h.kind].sha },
  );
  return finalize(lines.join("\n"), sources, s.manifest, now);
}

export function getPage(s: SnapshotStore, a: { path: string }, now: Date): string {
  const raw = a.path.trim();
  const p = /^https?:\/\//.test(raw)
    ? urlToPath(raw)
    : raw.replace(/^\/+|\/+$/g, "").replace(/^dads(\/|$)/, "") || "index";
  const page = s.getPage(p);
  if (!page) return finalize(notFound("ページ", p, s.allPaths()), [topSource(s)], s.manifest, now);
  return finalize(page.markdown, [siteSource(page)], s.manifest, now);
}
