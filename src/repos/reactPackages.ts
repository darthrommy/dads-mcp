import type { ComponentFile } from "../types.js";

/** import 先からパッケージ名を取り出す。相対パスと URL は undefined */
function packageName(spec: string): string | undefined {
  if (/^([a-z][a-z0-9+.-]*:|\/|\.)/i.test(spec)) return undefined;
  return spec.split("/").slice(0, spec.startsWith("@") ? 2 : 1).join("/");
}

const uncommentCss = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

/** tailwind.config.js、全体 CSS、postcss.config.js が使うパッケージ（出てくる順） */
export function configPackages(shared: ComponentFile[]): string[] {
  const text = (name: string) => shared.find((f) => f.path === name)?.content ?? "";
  const specs: string[] = [];
  // PostCSS の設定は plugins のキーがパッケージ名
  const plugins = /\bplugins\s*:\s*\{([\s\S]*)/.exec(text("postcss.config.js"))?.[1] ?? "";
  for (const [, key] of plugins.matchAll(/['"]?(@?[a-z][\w./-]*)['"]?\s*:\s*[{[]/gi)) specs.push(key);
  for (const name of ["tailwind.config.js", "postcss.config.js"]) {
    for (const [, spec] of text(name).matchAll(/(?:\brequire\(\s*|\bfrom\s+|\bimport\s+)['"]([^'"]+)['"]/g)) specs.push(spec);
  }
  for (const [, spec] of uncommentCss(text("globals.css")).matchAll(/@import\s+['"]([^'"]+)['"]/g)) specs.push(spec);
  return [...new Set(specs.flatMap((s) => packageName(s) ?? []))];
}

/** 導入手順の npm install に書かれているパッケージ */
export function installedInSteps(steps: string): Set<string> {
  const out = new Set<string>();
  for (const [, args] of steps.matchAll(/^\s*npm (?:install|i)\s+(.+)$/gm)) {
    for (const a of args.trim().split(/\s+/)) if (!a.startsWith("-")) out.add(a.replace(/(?!^)@.*$/, ""));
  }
  return out;
}
