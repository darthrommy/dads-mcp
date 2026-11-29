import type { TokenSnapshot } from "../types.js";

export type TokenCategory = "color" | "typography" | "radius" | "elevation";
export const TOKEN_CATEGORIES: TokenCategory[] = ["color", "typography", "radius", "elevation"];

const CSS_PREFIXES: Record<TokenCategory, string[]> = {
  color: ["--color-"],
  typography: ["--font-", "--line-height-"],
  radius: ["--border-radius-"],
  elevation: ["--elevation-"],
};

const JSON_PATHS: Record<TokenCategory, string[]> = {
  color: ["Color"],
  typography: ["Typography"],
  radius: ["Size", "BorderRadius"],
  elevation: ["Size", "Elevation"],
};

export function selectTokens(t: TokenSnapshot, category: TokenCategory | undefined, format: "css" | "json"): string {
  if (format === "json") {
    if (!category) return JSON.stringify(t.json, null, 2);
    let node: unknown = t.json;
    for (const key of JSON_PATHS[category]) node = (node as Record<string, unknown> | undefined)?.[key];
    return JSON.stringify(node ?? {}, null, 2);
  }
  const decls = t.css
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith("--"));
  const prefixes = category ? CSS_PREFIXES[category] : ["--"];
  const picked = decls.filter((l) => prefixes.some((p) => l.startsWith(p)));
  return `:root {\n${picked.map((l) => `  ${l}`).join("\n")}\n}`;
}

function parseHex(hex: string): [number, number, number] | undefined {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return undefined;
  const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1];
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
}

function luminance([r, g, b]: [number, number, number]): number {
  const lin = (v: number) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG 2 のコントラスト比。色が #rgb か #rrggbb でなければ NaN */
export function contrastRatio(a: string, b: string): number {
  const x = parseHex(a);
  const y = parseHex(b);
  if (!x || !y) return Number.NaN;
  const [hi, lo] = [luminance(x), luminance(y)].sort((p, q) => q - p);
  return (hi + 0.05) / (lo + 0.05);
}

/** :root の各行に、白と黒に対するコントラスト比のコメントを付ける。var() は tokens.css の中でたどる */
export function annotateContrast(css: string, allCss: string): string {
  const values = new Map([...allCss.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
  const resolve = (v: string, depth = 0): string | undefined => {
    const ref = /^var\((--[\w-]+)\)$/.exec(v);
    if (!ref) return parseHex(v) ? v : undefined;
    const next = values.get(ref[1]);
    return next && depth < 10 ? resolve(next, depth + 1) : undefined;
  };
  return css.replace(/^(\s*--[\w-]+\s*:\s*)([^;]+);$/gm, (line, _head: string, value: string) => {
    const hex = resolve(value.trim());
    if (!hex) return line;
    return `${line} /* 白 ${contrastRatio(hex, "#ffffff").toFixed(2)} / 黒 ${contrastRatio(hex, "#000000").toFixed(2)} */`;
  });
}

export function tokenUsage(version: string): string {
  return [
    "### 読み込み方法",
    "",
    "npm:",
    "",
    "```sh",
    "npm install @digital-go-jp/design-tokens",
    "```",
    "",
    "CDN:",
    "",
    "```html",
    `<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@digital-go-jp/design-tokens@${version}/dist/tokens.css">`,
    "```",
  ].join("\n");
}
