import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, expect, test } from "vitest";
import { SnapshotStore } from "../src/snapshot/store.js";
import { getComponent, getFoundation, getPage, getSetup, getTokens, listComponents, listFoundations, search } from "../src/tools/handlers.js";
import { UPDATE_COMMAND } from "../src/version.js";
import { writeFixtureSnapshot } from "./fixtures/snapshot.js";

let store: SnapshotStore;
const now = new Date("2026-11-18T12:00:00Z");
beforeAll(async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "dads-h-"));
  await writeFixtureSnapshot(dir);
  store = (await SnapshotStore.open(dir))!;
});

const bodyOf = (s: string) => s.split("\n\n---\n")[0];

test("resolves component names across notations", () => {
  const base = bodyOf(getComponent(store, { name: "button" }, now));
  for (const n of ["Button", "ボタン", "ボタン（概要）", "ＢＵＴＴＯＮ"]) expect(bodyOf(getComponent(store, { name: n }, now))).toBe(base);
  expect(getComponent(store, { name: "Breadcrumbs" }, now)).toContain("パンくずリストは架空です。");
});

test("getComponent default parts", () => {
  const out = getComponent(store, { name: "button" }, now);
  expect(out).toContain("ボタンは架空の操作部品です。");
  expect(out).toContain("架空の使い方の本文です。");
  expect(out).toContain("架空のアクセシビリティ本文です。");
  expect(out).toContain("```html");
  expect(out).toContain("## 仕様（架空）");
  expect(out).not.toContain("```tsx");
  expect(out).not.toContain(".dads-button { color");
});

test("getComponent react and css parts", () => {
  const out = getComponent(store, { name: "button", parts: ["react", "css"] }, now);
  expect(out).toContain("@digital-go-jp/tailwind-theme-plugin");
  expect(out).toContain("```tsx");
  expect(out).toContain("```css");
  expect(out).not.toContain("架空の使い方の本文です。");
});

test("missing part is reported", () => {
  expect(getComponent(store, { name: "breadcrumb", parts: ["usage"] }, now)).toContain("（usage はありません）");
});

test("unknown component suggests", () => {
  const out = getComponent(store, { name: "buton" }, now);
  expect(out).toContain("見つかりませんでした");
  expect(out).toContain("button");
});

test("attribution", () => {
  const out = getComponent(store, { name: "button" }, now);
  expect(out.trimEnd().endsWith("取得日: 2026-11-18")).toBe(true);
  expect(out).toContain(
    "出典: 「ボタン（概要）」（デジタル庁デザインシステム）https://design.digital.go.jp/dads/components/button/ を dads-mcp が取得・整形",
  );
  expect(out).toContain(
    "出典: digital-go-jp/design-system-example-components-html（MIT License）https://github.com/digital-go-jp/design-system-example-components-html/blob/abc1234def5678abc1234def5678abc1234def56/src/components/button/playground.html commit abc1234",
  );
});

test("truncates long output", () => {
  const out = getPage(store, { path: "guidance/long" }, now);
  const body = bodyOf(out);
  expect(body).toContain("20000 文字で切りました");
  expect(body.length).toBeLessThan(20200);
});

test("stale notice", () => {
  expect(listComponents(store, {}, new Date("2026-12-31T00:00:00Z"))).toContain(UPDATE_COMMAND);
  expect(listComponents(store, {}, new Date("2026-11-30T00:00:00Z"))).not.toContain(UPDATE_COMMAND);
});

test("listComponents table", () => {
  const out = listComponents(store, {}, now);
  expect(out).toContain("| slug | 名前 | 概要 | ガイドライン | HTML | React |");
  expect(out).toMatch(/\| button \| ボタン \| ボタンは架空の操作部品です。 \| ○ \| ○ \| ○ \|/);
});

test("foundations", () => {
  expect(listFoundations(store, {}, now)).toContain("color-palette");
  expect(getFoundation(store, { topic: "color" }, now)).toContain("架空のカラー本文です。");
  expect(getFoundation(store, { topic: "color", subpage: "color-palette" }, now)).toContain("架空のパレット本文です。");
  expect(getFoundation(store, { topic: "colour" }, now)).toContain("color");
});

test("tokens", () => {
  const out = getTokens(store, { category: "color" }, now);
  expect(out).toContain("--color-primitive-blue-50");
  expect(out).toContain("design-tokens@2.1.0/dist/tokens.css");
  expect(out).toContain("出典: @digital-go-jp/design-tokens v2.1.0（MIT License）");
  expect(JSON.parse(getTokens(store, { category: "radius", format: "json" }, now).split("```json\n")[1].split("\n```")[0])).toHaveProperty("Full");
});

test("spacing tokens redirect", () => {
  expect(getTokens(store, { category: "spacing" }, now)).toContain("get_foundation");
});

test("unknown token category suggests", () => {
  expect(getTokens(store, { category: "colors" }, now)).toContain("color");
});

test("search hit and no hit", () => {
  expect(search(store, { query: "無効" }, now)).toContain("https://design.digital.go.jp/dads/components/button/usage/");
  expect(search(store, { query: "存在しない語" }, now)).toContain("一致するページはありませんでした");
});

test("getPage accepts url and path forms", () => {
  for (const p of ["foundations/spacing", "/foundations/spacing/", "dads/foundations/spacing", "https://design.digital.go.jp/dads/foundations/spacing/"]) {
    expect(getPage(store, { path: p }, now)).toContain("架空の余白の本文です。");
  }
  expect(getPage(store, { path: "foundations/spacin" }, now)).toContain("foundations/spacing");
});

const SHA = "abc1234def5678abc1234def5678abc1234def56";
const htmlUrl = (file: string) => `https://github.com/digital-go-jp/design-system-example-components-html/blob/${SHA}/src/components/button/${file}`;
const sourcesOf = (s: string) => s.split("\n\n---\n")[1];

test("html part returns the representative example body and lists the others", () => {
  const out = getComponent(store, { name: "button" }, now);
  const body = bodyOf(out);
  expect(body).toContain("### playground.html");
  expect(body).toContain('<button class="dads-button">架空</button>');
  expect(body).not.toContain("<!DOCTYPE");
  expect(body).not.toContain('<link rel="stylesheet"');
  expect(body).not.toContain("架空のリンク");
  expect(body).not.toContain("架空の行");
  expect(body).toContain("with-link.html: リンク付き（架空）");
  expect(body).toContain('example: "with-link"');
  expect(sourcesOf(out)).toContain(htmlUrl("playground.html"));
  expect(sourcesOf(out)).not.toContain(htmlUrl("with-link.html"));
  expect(sourcesOf(out)).not.toContain(htmlUrl("huge.html"));
});

test("dependency list is shown whatever parts are requested", () => {
  const body = bodyOf(getComponent(store, { name: "button", parts: ["css"] }, now));
  expect(body).toContain("## 読み込むファイル");
  expect(body).toContain("https://fonts.googleapis.com/css2?family=Fake+Sans&display=swap");
  expect(body).toContain("global.css");
  expect(body).toContain("get_setup");
  expect(body).toContain('get_component("breadcrumb", parts: ["css"])');
  expect(body).toContain("button.js");
  expect(body).toMatch(/breadcrumbs\.css.*with-link\.html/);
  expect(body.indexOf("## 読み込むファイル")).toBeLessThan(body.indexOf("## CSS"));
});

test("example picks one example", () => {
  for (const example of ["with-link", "with-link.html"]) {
    const out = getComponent(store, { name: "button", example }, now);
    const body = bodyOf(out);
    expect(body).toContain('<a class="dads-button" href="#">架空のリンク</a>');
    expect(body).toContain('<script type="module" src="button.js"></script>');
    expect(body).not.toContain('<button class="dads-button">架空</button>');
    expect(body).not.toContain("## 概要");
    expect(sourcesOf(out)).toContain(htmlUrl("with-link.html"));
  }
  const missing = getComponent(store, { name: "button", example: "with-lnk" }, now);
  expect(missing).toContain("見つかりませんでした");
  expect(missing).toContain("with-link");
});

test("example all omits whole files that do not fit and says how to get them", () => {
  const out = getComponent(store, { name: "button", parts: ["html"], example: "all" }, now);
  const body = bodyOf(out);
  expect(body.length).toBeLessThanOrEqual(20000);
  expect(body).not.toContain("文字で切りました");
  expect(body).toContain("架空のリンク");
  expect(body).not.toContain("架空の行");
  expect(body).toContain("## 省いた内容");
  expect(body).toContain('get_component("button", parts: ["html"], example: "huge")');
  expect(sourcesOf(out)).toContain(htmlUrl("with-link.html"));
  expect(sourcesOf(out)).not.toContain(htmlUrl("huge.html"));
});

test("a single oversized example is cut at a line boundary with its local path", () => {
  const out = getComponent(store, { name: "button", example: "huge" }, now);
  const body = bodyOf(out);
  expect(body.length).toBeLessThanOrEqual(20000);
  expect(body).toContain("<span>架空の行 1</span>");
  const code = body.split("```html\n")[1].split("\n```")[0];
  for (const line of code.split("\n").filter(Boolean)) expect(line).toMatch(/^<span>架空の行 \d+<\/span>$/);
  expect(body).toContain(`<span>架空の行 ${code.split("\n").filter(Boolean).length}</span>`);
  expect(body).toContain(store.localPath("html", "button", "huge.html"));
  expect(sourcesOf(out)).toContain(htmlUrl("huge.html"));
});

test("file returns a single file", () => {
  const out = getComponent(store, { name: "button", file: "button.js" }, now);
  expect(bodyOf(out)).toContain("架空のスクリプト");
  expect(bodyOf(out)).not.toContain("## 概要");
  expect(getComponent(store, { name: "button", file: "nope.css" }, now)).toContain("button.css");
});

test("js and spec parts", () => {
  expect(getComponent(store, { name: "button", parts: ["js"] }, now)).toContain("```js\n// 架空のスクリプト");
  const spec = bodyOf(getComponent(store, { name: "button", parts: ["spec"] }, now));
  expect(spec).toContain("| data-size | lg, sm |");
  expect(spec).toContain("dads-button");
  expect(spec).toContain("__label");
});

test("react part falls back to stories when there is no component file", () => {
  const card = bodyOf(getComponent(store, { name: "card", parts: ["react"] }, now));
  expect(card).toContain("### Card.stories.tsx");
  expect(card).toContain("架空のカード");
  expect(card).toContain("Storybook");
  expect(card).not.toContain("### index.ts");
  const button = bodyOf(getComponent(store, { name: "button", parts: ["react"] }, now));
  expect(button).not.toContain("Button.stories.tsx");
  expect(button).toContain("### Button.tsx");
});

test("resolves each part of a name split by ／", () => {
  for (const name of ["テーブル", "データテーブル", "テーブル／データテーブル"]) {
    expect(getComponent(store, { name }, now)).toContain("テーブルは架空です。");
  }
});

test("getSetup gives load order, the token gap and global.css without :root", () => {
  const out = getSetup(store, {}, now);
  const body = bodyOf(out);
  expect(body).toContain("https://fonts.googleapis.com/css2?family=Fake+Sans&display=swap");
  const tokensAt = body.indexOf("design-tokens@2.1.0/dist/tokens.css");
  expect(tokensAt).toBeGreaterThan(0);
  expect(tokensAt).toBeLessThan(body.indexOf('href="global.css"'));
  expect(body).toContain("--border-radius-*");
  expect(body).toContain(".dads-u-visually-hidden");
  expect(body).not.toContain("--color-primitive-blue-50: #e8f1fe");
  expect(body).toContain("full: true");
  expect(sourcesOf(out)).toContain("https://github.com/digital-go-jp/design-system-example-components-html/blob/abc1234def5678abc1234def5678abc1234def56/src/global.css");
  expect(sourcesOf(out)).toContain("@digital-go-jp/design-tokens v2.1.0");
  expect(getSetup(store, { full: true }, now)).toContain("--color-primitive-blue-50: #e8f1fe");
});

test("getSetup for react gives versions, config and the React 18 notes", () => {
  const out = getSetup(store, { target: "react" }, now);
  const body = bodyOf(out);
  for (const s of ["架空の設定", "架空の全体 CSS", "架空の手順です。", "架空の forwardRef の説明です。", "架空のプラグイン"]) expect(body).toContain(s);
  expect(body).not.toContain("<Unstyled>");
  expect(body).not.toContain("storybook/addon-docs");
  expect(body).toContain("| react | ^19.0.0 |");
  expect(body).toContain("| tailwindcss | ^3.4.19 |");
  expect(body).toContain("| @digital-go-jp/tailwind-theme-plugin | ^1.0.1 |");
  expect(body).toContain("9.0.0");
  expect(body).toContain("^3.4.17 || ^4.0.0");
  expect(body).toContain("メジャーバージョンが違います");
  const src = sourcesOf(out);
  for (const p of ["src/docs/getting-started.mdx", "tailwind.config.js", ".storybook/globals.css", "docs/using-with-react-v18.md", "package.json"]) {
    expect(src).toContain(`/design-system-example-components-react/blob/${SHA}/${p}`);
  }
  expect(src).toContain("出典: @digital-go-jp/tailwind-theme-plugin v9.0.0（MIT License）");
  expect(getSetup(store, {}, now)).toContain('get_setup(target: "react")');
  expect(getComponent(store, { name: "button", parts: ["react"] }, now)).toContain('get_setup(target: "react")');
});

test("search finds the React setup documents", () => {
  const out = search(store, { query: "fake-config" }, now);
  expect(out).toContain(`/design-system-example-components-react/blob/${SHA}/src/docs/getting-started.mdx`);
  expect(out).toContain("React版ドキュメント");
  expect(search(store, { query: "tailwind.config.js" }, now)).toContain('get_setup(target: "react")');
});

test("getTokens explains what global.css lacks", () => {
  const out = getTokens(store, {}, now);
  expect(out).toContain("global.css");
  expect(out).toContain("--border-radius-*");
  expect(out).toContain("get_setup");
});

test("search covers repository docs and labels kinds", () => {
  const out = search(store, { query: "aria-pressed" }, now);
  expect(out).toContain("HTML版ドキュメント");
  expect(out).toContain(htmlUrl("button.md"));
  expect(search(store, { query: "無効" }, now)).toContain("ガイドライン");
});

const codeOf = (s: string, lang: string) => bodyOf(s).split(`\`\`\`${lang}\n`)[1].split("\n```")[0].split("\n");

test("a cut file tells how to continue with from_line", () => {
  const raw = store.repos.html.components.find((c) => c.dir === "button")!.files.find((f) => f.path === "huge.html")!.content.split("\n");
  const first = getComponent(store, { name: "button", file: "huge.html" }, now);
  const next = Number(/get_component\("button", file: "huge\.html", from_line: (\d+)\)/.exec(bodyOf(first))![1]);
  expect(codeOf(first, "html").length).toBe(next - 1);
  const second = getComponent(store, { name: "button", file: "huge.html", from_line: next }, now);
  expect(codeOf(second, "html")[0]).toBe(raw[next - 1]);
  expect(bodyOf(second)).toContain(`${next} 行目から`);
  expect(getComponent(store, { name: "button", file: "huge.html", from_line: 99999 }, now)).toContain("行目はありません");
});

test("a cut example tells how to continue with from_line", () => {
  const first = getComponent(store, { name: "button", example: "huge" }, now);
  const next = Number(/get_component\("button", example: "huge", from_line: (\d+)\)/.exec(bodyOf(first))![1]);
  const second = getComponent(store, { name: "button", example: "huge", from_line: next }, now);
  expect(codeOf(second, "html")[0]).toBe(`<span>架空の行 ${next}</span>`);
});

test("default answer mentions the other ways to call get_component", () => {
  const body = bodyOf(getComponent(store, { name: "button" }, now));
  for (const s of ['parts: ["spec"]', 'parts: ["js"]', "example:", "file:"]) expect(body).toContain(s);
});

test("search by file name points to the tool that returns the file", () => {
  expect(search(store, { query: "global.css" }, now)).toContain("get_setup");
  expect(search(store, { query: "global.css" }, now)).not.toContain("一致するページはありませんでした");
  expect(search(store, { query: "button.css" }, now)).toContain('get_component("button", file: "button.css")');
});

test("examples with untyped buttons get a note about forms", () => {
  expect(bodyOf(getComponent(store, { name: "button" }, now))).toContain('type="button"');
  expect(bodyOf(getComponent(store, { name: "button" }, now))).toContain("type 属性がありません");
  expect(bodyOf(getComponent(store, { name: "button", example: "with-link" }, now))).not.toContain("type 属性がありません");
});

test("Storybook stylesheets are kept out of css and spec and marked in the file list", () => {
  const css = bodyOf(getComponent(store, { name: "button", parts: ["css"] }, now));
  expect(css).not.toContain(".sb-story");
  expect(css).toMatch(/button\.stories\.css[^\n]*Storybook/);
  expect(bodyOf(getComponent(store, { name: "button", parts: ["spec"] }, now))).not.toContain("dads-heading");
});

test("examples say their paths follow the repository layout", () => {
  expect(bodyOf(getComponent(store, { name: "button" }, now))).toContain("src/components/");
});

test("code is kept before guideline text when over the limit", () => {
  const body = bodyOf(getComponent(store, { name: "long-usage", parts: ["usage", "css"] }, now));
  expect(body).toContain(".dads-long-usage { color: green; }");
  expect(body).toContain('get_component("long-usage", parts: ["usage"])');
});

test("links in repository docs are rewritten to calls or plain text", () => {
  const body = bodyOf(getComponent(store, { name: "button" }, now));
  expect(body).toContain('リンク付き（`example: "with-link"`）');
  expect(body).toContain('パンくず（`get_component("breadcrumb", file: "breadcrumbs.md")`）');
  expect(body).toContain("[外](https://example.com/x)");
  expect(body).not.toContain("stories.ts?controls");
  expect(body).not.toContain("?path=");
  expect(body).toContain("、Storybook、文書、");
});

test("an answer that reaches the end of a file says so", () => {
  const raw = store.repos.html.components.find((c) => c.dir === "button")!.files.find((f) => f.path === "huge.html")!.content.split("\n");
  const body = bodyOf(getComponent(store, { name: "button", file: "huge.html", from_line: raw.length - 5 }, now));
  expect(body).toContain(`${raw.length - 1} 行目まで。ファイルの終わりです`);
});

test("getSetup says the examples need a local server", () => {
  expect(bodyOf(getSetup(store, {}, now))).toContain("file://");
});

test("lines that held only a Storybook link are dropped", () => {
  const body = bodyOf(getComponent(store, { name: "button" }, now));
  expect(body.split("\n").map((l) => l.trim())).not.toContain("Playground");
  expect(body.split("\n").map((l) => l.trim())).not.toContain("- Bullet");
});

test("color tokens carry contrast ratios against white and black", () => {
  const out = getTokens(store, { category: "color" }, now);
  expect(out).toMatch(/--color-primitive-blue-50: #e8f1fe; \/\* 白 1\.\d\d \/ 黒 \d+\.\d\d \*\//);
  expect(out).toMatch(/--color-neutral-white: #ffffff; \/\* 白 1\.00 \/ 黒 21\.00 \*\//);
  expect(out).toContain("コントラスト比");
  expect(getTokens(store, { category: "radius" }, now)).not.toContain("/* 白");
});

test("css that puts pseudo-elements at z-index -1 gets a note about stacking", () => {
  expect(bodyOf(getComponent(store, { name: "button", parts: ["css"] }, now))).toContain("isolation: isolate");
  expect(bodyOf(getComponent(store, { name: "long-usage", parts: ["css"] }, now))).not.toContain("isolation: isolate");
});

test("the stacking note is also shown when the css is fetched with file and from_line", () => {
  for (const from_line of [undefined, 2]) {
    expect(bodyOf(getComponent(store, { name: "button", file: "button.css", from_line }, now))).toContain("isolation: isolate");
  }
});

test("react part puts the implementation first and only names the tests", () => {
  const body = bodyOf(getComponent(store, { name: "panel", parts: ["react"] }, now));
  const at = (f: string) => body.indexOf(`### ${f}`);
  expect(at("Panel.tsx")).toBeGreaterThan(0);
  expect(at("Panel.tsx")).toBeLessThan(at("usePanel.ts"));
  expect(at("usePanel.ts")).toBeLessThan(at("index.ts"));
  expect(at("index.ts")).toBeLessThan(at("component-spec.md"));
  expect(at("Panel.test.tsx")).toBe(-1);
  expect(body).not.toContain("架空のテスト");
  expect(body).toContain('get_component("panel", file: "Panel.test.tsx")');
});

test("react part lists the components it imports, ignoring tests and stories", () => {
  const body = bodyOf(getComponent(store, { name: "panel", parts: ["react"] }, now));
  expect(body).toContain('Button: `get_component("button", parts: ["react"])`');
  expect(body).toContain("Slot（スナップショットにありません）");
  expect(body).not.toMatch(/^- Card/m);
});

test("the html file list is left out when only react is requested", () => {
  expect(bodyOf(getComponent(store, { name: "button", parts: ["react"] }, now))).not.toContain("## 読み込むファイル");
  expect(bodyOf(getComponent(store, { name: "button", parts: ["react", "css"] }, now))).toContain("## 読み込むファイル");
});

test("selection part returns only the sections about choosing a component", () => {
  const out = getComponent(store, { name: "button", parts: ["selection"] }, now);
  const body = bodyOf(out);
  for (const s of ["架空の注意です。", "架空の続きです。", "架空の関連です。"]) expect(body).toContain(s);
  expect(body).not.toContain("架空のほかの本文です。");
  expect(body).not.toContain("二文目です。");
  expect(body).not.toContain("## 読み込むファイル");
  expect(sourcesOf(out)).toContain("https://design.digital.go.jp/dads/components/button/ ");
  expect(getComponent(store, { name: "breadcrumb", parts: ["selection"] }, now)).toContain("（selection はありません）");
});

test("a component without a guideline page points to foundations with the same word", () => {
  expect(bodyOf(getComponent(store, { name: "card" }, now))).toContain('get_foundation("card-text")');
  expect(bodyOf(getComponent(store, { name: "button" }, now))).not.toContain("get_foundation(");
});

test("getSetup full continues with from_line down to the last line", () => {
  const file = store.repos.html.shared[0];
  const original = file.content;
  const total = 1500;
  file.content = Array.from({ length: total }, (_, i) => `.fake-${i + 1} { color: red; }`).join("\n") + "\n";
  try {
    const seen: string[] = [];
    let from: number | undefined;
    for (let i = 0; i < 10; i++) {
      const body = bodyOf(getSetup(store, { full: true, from_line: from }, now));
      seen.push(...codeOf(body, "css"));
      const next = /get_setup\(full: true, from_line: (\d+)\)/.exec(body);
      if (!next) break;
      from = Number(next[1]);
    }
    expect(seen).toEqual(file.content.trimEnd().split("\n"));
    expect(bodyOf(getSetup(store, { full: true, from_line: total }, now))).toContain(`${total} 行目まで。ファイルの終わりです`);
    expect(getSetup(store, { full: true, from_line: total + 1 }, now)).toContain("行目はありません");
  } finally {
    file.content = original;
  }
});

test("no line is lost between a cut file and its continuation, even around blank lines", () => {
  const file = store.repos.html.components.find((c) => c.dir === "button")!.files.find((f) => f.path === "button.js")!;
  const original = file.content;
  try {
    // 1 行目の長さを変えて切れ目を少しずつずらし、空行にも当てる
    for (let pad = 0; pad < 60; pad++) {
      const lines = Array.from({ length: 2000 }, (_, i) => (i % 3 === 0 ? "" : `const fake${i} = ${i};`));
      file.content = [`// ${"x".repeat(pad)}`, ...lines, "end();"].join("\n") + "\n";
      const seen: string[] = [];
      let from: number | undefined;
      for (let i = 0; i < 10; i++) {
        const out = getComponent(store, { name: "button", file: "button.js", from_line: from }, now);
        seen.push(...codeOf(out, "js"));
        const next = /from_line: (\d+)\)` で取れます/.exec(out);
        if (!next) break;
        from = Number(next[1]);
      }
      expect(seen).toEqual(file.content.trimEnd().split("\n"));
    }
  } finally {
    file.content = original;
  }
});

test("a file name used by both versions can be fetched from either", () => {
  const plain = bodyOf(getComponent(store, { name: "button", file: "button.css" }, now));
  expect(plain).toContain(".dads-button");
  expect(plain).toContain('get_component("button", file: "Button/button.css")');
  const react = bodyOf(getComponent(store, { name: "button", file: "Button/button.css" }, now));
  expect(react).toContain(".react-only");
  expect(react).not.toContain(".dads-button");
  expect(bodyOf(getComponent(store, { name: "button", file: "button/button.css" }, now))).toContain(".dads-button");
  expect(bodyOf(getComponent(store, { name: "button", parts: ["react"] }, now))).toContain(".react-only");
  expect(search(store, { query: "button.css" }, now)).toContain('get_component("button", file: "Button/button.css")');
});

test("the final newline is not counted as a line", () => {
  const body = bodyOf(getComponent(store, { name: "button", file: "button.css", from_line: 2 }, now));
  expect(body).toContain("（4 行目まで。ファイルの終わりです）");
  expect(getComponent(store, { name: "button", file: "button.css", from_line: 5 }, now)).toContain("5 行目はありません（全 4 行）");
});

test("listComponents marks react entries that only have stories", () => {
  const out = listComponents(store, {}, now);
  expect(out).toMatch(/\| card \|.*\| 作例のみ \|/);
  expect(out).toMatch(/\| panel \|.*\| ○ \|/);
});

test("getSetup for react gives the PostCSS config, the packages the steps leave out and the migration guide", () => {
  const out = getSetup(store, { target: "react" }, now);
  const body = bodyOf(out);
  expect(body).toContain("架空の PostCSS 設定");
  expect(body).toContain("| @fake/queries | ^0.1.1 |");
  expect(body).toContain("| fake-prefixer | ^10.0.0 |");
  expect(body).toContain('npm install "tailwindcss@^3.4.19" "fake-prefixer@^10.0.0" "@fake/queries@^0.1.1" "@digital-go-jp/design-tokens@^2.0.1"');
  expect(body).toContain("架空の移行ガイド");
  expect(body).toContain("ビルドツール");
  expect(sourcesOf(out)).toContain(`/design-system-example-components-react/blob/${SHA}/postcss.config.js`);
});

test("search falls back to the React setup files when no page matches", () => {
  const out = search(store, { query: "架空の移行ガイド" }, now);
  expect(out).toContain("MIGRATION.md");
  expect(out).toContain('get_setup(target: "react")');
  expect(search(store, { query: "@fake/queries" }, now)).toContain("tailwind.config.js");
});

test("not-found answers say what to try next", () => {
  const out = getComponent(store, { name: "架空のない部品" }, now);
  expect(out).toContain("list_components");
  expect(out).toContain("search");
  expect(search(store, { query: "存在しない語" }, now)).toContain("list_components");
});

test("a missing accessibility part points to the shared foundations", () => {
  const out = getComponent(store, { name: "breadcrumb", parts: ["accessibility"] }, now);
  expect(out).toContain("（accessibility はありません）");
  expect(out).toContain('get_foundation("color", subpage: "accessibility")');
});

test("the summary is always attributed", () => {
  const out = getComponent(store, { name: "button", parts: ["js"] }, now);
  expect(sourcesOf(out)).toContain("https://design.digital.go.jp/dads/components/button/");
});

test("search lists matching React setup files even when pages match", () => {
  const out = search(store, { query: "架空" }, now);
  expect(out).toContain("の検索結果（");
  expect(out).toContain("MIGRATION.md（React 版の設定）");
});

test("search with several words and no match gives the count of each word", () => {
  const out = search(store, { query: "ボタン 存在しない語" }, now);
  expect(out).toMatch(/「ボタン」[1-9]\d* 件/);
  expect(out).toContain("「存在しない語」0 件");
});
