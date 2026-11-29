// dev-proxy のテスト用の小さな MCP サーバー。起動時に読んだ版をツールの説明に入れる
import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const version = readFileSync(process.argv[2], "utf8").trim();
const server = new McpServer({ name: "fake", version: "0.0.0" });
server.registerTool("version", { description: `version ${version}` }, async () => ({ content: [{ type: "text", text: version }] }));
server.registerTool(
  "slow",
  { description: "slow", inputSchema: { ms: z.number() } },
  async ({ ms }) => {
    await new Promise((r) => setTimeout(r, ms));
    return { content: [{ type: "text", text: `slow ${version}` }] };
  },
);
await server.connect(new StdioServerTransport());
