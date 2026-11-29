/** .mdx から、import 文と、レイアウト用のタグだけの行を除く。コードブロックの中はそのまま残す */
export function plainMdx(text: string): string {
  let inCode = false;
  return text
    .split("\n")
    .filter((line) => {
      if (/^\s*```/.test(line)) inCode = !inCode;
      if (inCode) return true;
      return !/^import\s.+\sfrom\s/.test(line) && !/^\s*<\/?(Meta|Unstyled|div)\b[^>]*>\s*$/.test(line);
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
