import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, expect, test } from "vitest";

const proxy = path.resolve("scripts/dev-proxy.ts");
const fake = path.resolve("tests/fixtures/devproxy/server.mjs");
let client: Client | undefined;
afterEach(async () => {
  await client?.close();
  client = undefined;
});

async function start() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "dads-proxy-"));
  const versionFile = path.join(dir, "version.txt");
  writeFileSync(versionFile, "1");
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [proxy, "--watch", dir, "--debounce", "100", "--", process.execPath, fake, versionFile],
    stderr: "pipe",
  });
  client = new Client({ name: "t", version: "0" });
  let changed = 0;
  client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
    changed++;
  });
  await client.connect(transport);
  return { client, versionFile, changed: () => changed };
}

const text = (r: unknown) => (r as { content: { text: string }[] }).content[0].text;
const until = async (cond: () => boolean | Promise<boolean>, ms = 10000) => {
  const end = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 50));
  }
};

test("restarts the server when the watched directory changes and announces new tools", async () => {
  const { client, versionFile, changed } = await start();
  expect((await client.listTools()).tools.find((t) => t.name === "version")?.description).toBe("version 1");
  writeFileSync(versionFile, "2");
  await until(() => changed() > 0);
  expect((await client.listTools()).tools.find((t) => t.name === "version")?.description).toBe("version 2");
  expect(text(await client.callTool({ name: "version", arguments: {} }))).toBe("2");
}, 20000);

test("a request in flight during a restart is answered by the new server", async () => {
  const { client, versionFile } = await start();
  const pending = client.callTool({ name: "slow", arguments: { ms: 1500 } });
  await new Promise((r) => setTimeout(r, 200));
  writeFileSync(versionFile, "2");
  expect(text(await pending)).toBe("slow 2");
}, 20000);
