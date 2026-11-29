// 開発用の MCP プロキシ。クライアント（Claude Code など）とサーバーの間に入り、
// --watch のディレクトリ（既定は dist/）が変わったらサーバーを起動し直す。
// 起動し直したあとは初期化をやり直し、途中だった要求を新しいサーバーに送り直し、
// notifications/tools/list_changed をクライアントに送る。クライアントは再接続しなくてよい。
//
// 使い方: node scripts/dev-proxy.ts [--watch <dir>] [--debounce <ms>] [-- <command> <args...>]
// 既定の command は node dist/cli.js。標準出力は MCP の通信に使うので、ログは標準エラーに出す。
import { type ChildProcess, spawn } from "node:child_process";
import { watch } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

interface Msg {
  jsonrpc: "2.0";
  id?: string | number | null;
  method?: string;
  params?: unknown;
  result?: { capabilities?: { tools?: Record<string, unknown> } } & Record<string, unknown>;
  error?: unknown;
}

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPLAY_ID = "dads-dev-proxy-initialize";

function parseArgs(argv: string[]) {
  let watchDir = path.join(repo, "dist");
  let debounce = 500;
  const sep = argv.indexOf("--");
  const cmd = sep >= 0 ? argv.slice(sep + 1) : [process.execPath, path.join(repo, "dist", "cli.js")];
  const opts = sep >= 0 ? argv.slice(0, sep) : argv;
  for (let i = 0; i < opts.length; i++) {
    if (opts[i] === "--watch") watchDir = path.resolve(opts[++i]);
    else if (opts[i] === "--debounce") debounce = Number(opts[++i]);
    else throw new Error(`知らない引数です: ${opts[i]}`);
  }
  if (cmd.length === 0) throw new Error("-- のあとに起動するコマンドがありません");
  return { watchDir, debounce, cmd };
}

const { watchDir, debounce, cmd } = parseArgs(process.argv.slice(2));
const log = (m: string) => process.stderr.write(`[dev-proxy] ${m}\n`);
const write = (stream: NodeJS.WritableStream | null | undefined, msg: Msg) => stream?.write(`${JSON.stringify(msg)}\n`);
const key = (id: Msg["id"]) => JSON.stringify(id);

let child: ChildProcess | undefined;
let generation = 0;
/** 新しいサーバーの初期化が終わるまでは false */
let ready = true;
let initReq: Msg | undefined;
let initializedNote: Msg | undefined;
/** クライアントからの要求で、まだ応答していないもの */
const inflight = new Map<string, Msg>();
/** 初期化を待つ間の、要求以外のメッセージ */
let queue: Msg[] = [];

function startChild(replay: boolean): void {
  const gen = ++generation;
  const c = spawn(cmd[0], cmd.slice(1), { stdio: ["pipe", "pipe", "inherit"] });
  child = c;
  ready = !replay || !initReq;

  createInterface({ input: c.stdout! }).on("line", (line) => {
    if (gen !== generation || !line.trim()) return;
    let msg: Msg;
    try {
      msg = JSON.parse(line) as Msg;
    } catch {
      log(`JSON でない出力を捨てました: ${line.slice(0, 200)}`);
      return;
    }
    if (msg.id === REPLAY_ID) {
      ready = true;
      if (initializedNote) write(c.stdin, initializedNote);
      for (const m of inflight.values()) if (m.method !== "initialize") write(c.stdin, m);
      const q = queue;
      queue = [];
      for (const m of q) write(c.stdin, m);
      write(process.stdout, { jsonrpc: "2.0", method: "notifications/tools/list_changed" });
      log("サーバーを起動し直しました");
      return;
    }
    if (msg.id !== undefined && msg.method === undefined) {
      if (initReq && key(msg.id) === key(initReq.id) && msg.result?.capabilities) {
        msg.result.capabilities.tools = { ...msg.result.capabilities.tools, listChanged: true };
      }
      inflight.delete(key(msg.id));
    }
    write(process.stdout, msg);
  });

  c.on("exit", (code, signal) => {
    if (gen !== generation) return;
    log(`サーバーが終了しました（${code ?? signal}）。1 秒後に起動し直します`);
    setTimeout(restart, 1000);
  });

  if (replay && initReq) write(c.stdin, { ...initReq, id: REPLAY_ID });
}

function restart(): void {
  const old = child;
  startChild(true);
  old?.kill();
}

createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  let msg: Msg;
  try {
    msg = JSON.parse(line) as Msg;
  } catch {
    log(`クライアントからの JSON でない入力を捨てました: ${line.slice(0, 200)}`);
    return;
  }
  if (msg.method === "initialize") initReq = msg;
  if (msg.method === "notifications/initialized") initializedNote = msg;
  const isRequest = msg.method !== undefined && msg.id !== undefined;
  if (isRequest) inflight.set(key(msg.id), msg);
  if (ready) write(child?.stdin, msg);
  else if (!isRequest) queue.push(msg);
});

process.stdin.on("end", () => {
  generation++;
  child?.kill();
  process.exit(0);
});

let timer: NodeJS.Timeout | undefined;
watch(watchDir, { recursive: true }, () => {
  clearTimeout(timer);
  timer = setTimeout(() => {
    log(`${watchDir} が変わりました`);
    restart();
  }, debounce);
});

startChild(false);
log(`${cmd.join(" ")} を起動し、${watchDir} を見ています`);
