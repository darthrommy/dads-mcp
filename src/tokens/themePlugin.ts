import type { Http } from "../http.js";
import { readTarFiles } from "../tarball.js";
import type { ThemePlugin } from "../types.js";

export const THEME_PLUGIN = "@digital-go-jp/tailwind-theme-plugin";
const REGISTRY_LATEST = `https://registry.npmjs.org/${THEME_PLUGIN}/latest`;
const README = "package/README.md";
const MIGRATION = "package/MIGRATION.md";

export async function fetchThemePlugin(http: Http): Promise<ThemePlugin> {
  const meta = await http.json<{ version: string; peerDependencies?: Record<string, string>; dist: { tarball: string } }>(REGISTRY_LATEST);
  const files = await readTarFiles(await http.buffer(meta.dist.tarball), (p) => p === README || p === MIGRATION);
  return {
    version: meta.version,
    peer: meta.peerDependencies?.tailwindcss ?? "",
    readme: files.get(README) ?? "",
    migration: files.get(MIGRATION) ?? "",
  };
}
