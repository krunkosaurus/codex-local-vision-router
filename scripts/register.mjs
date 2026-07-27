#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const serverPath = path.join(repoRoot, "server", "server.mjs");

function usage() {
  console.log(`Register Local Vision Router with Codex

Usage:
  node scripts/register.mjs [options]

Options:
  --base-url URL       OpenAI-compatible base URL
                       (default: http://127.0.0.1:1234/v1)
  --model MODEL        Vision model identifier
                       (default: qwen3.5-4b-mlx)
  --name NAME          Codex MCP server name (default: local_vision)
  --allow-remote       Permit a non-loopback endpoint
  --replace            Replace an existing MCP entry with the same name
  -h, --help           Show this help

The active CODEX_HOME is respected. This command does not edit model-provider
credentials or copy images.`);
}

function parseArgs(argv) {
  const options = {
    baseUrl:
      process.env.LOCAL_VISION_BASE_URL ?? "http://127.0.0.1:1234/v1",
    model: process.env.LOCAL_VISION_MODEL ?? "qwen3.5-4b-mlx",
    name: "local_vision",
    allowRemote: false,
    replace: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "-h" || arg === "--help") {
      usage();
      process.exit(0);
    }
    if (arg === "--allow-remote") {
      options.allowRemote = true;
      continue;
    }
    if (arg === "--replace") {
      options.replace = true;
      continue;
    }
    if (["--base-url", "--model", "--name"].includes(arg)) {
      const value = argv[index + 1];
      if (!value) {
        throw new Error(`${arg} requires a value`);
      }
      index += 1;
      if (arg === "--base-url") options.baseUrl = value;
      if (arg === "--model") options.model = value;
      if (arg === "--name") options.name = value;
      continue;
    }
    throw new Error(`unknown option: ${arg}`);
  }
  return options;
}

function codexCommand() {
  return process.platform === "win32" ? "codex.cmd" : "codex";
}

function runCodex(args, stdio = "inherit") {
  return spawnSync(codexCommand(), args, {
    env: process.env,
    encoding: "utf8",
    stdio,
  });
}

function isLoopback(baseUrl) {
  const hostname = new URL(baseUrl).hostname;
  return new Set(["127.0.0.1", "::1", "localhost"]).has(hostname);
}

let options;
try {
  options = parseArgs(process.argv.slice(2));
  if (!isLoopback(options.baseUrl) && !options.allowRemote) {
    throw new Error(
      "refusing a remote endpoint without --allow-remote; images may leave the machine",
    );
  }
} catch (error) {
  console.error(`register: ${error.message}`);
  process.exit(2);
}

const versionCheck = runCodex(["--version"], "pipe");
if (versionCheck.error?.code === "ENOENT") {
  console.error("register: codex was not found on PATH");
  process.exit(1);
}
if (versionCheck.status !== 0) {
  console.error("register: unable to run codex --version");
  process.exit(1);
}

const existing = runCodex(["mcp", "get", options.name], "pipe");
if (existing.status === 0 && !options.replace) {
  console.error(
    `register: MCP server '${options.name}' already exists; use --replace to replace it`,
  );
  process.exit(1);
}
if (existing.status === 0 && options.replace) {
  const removed = runCodex(["mcp", "remove", options.name]);
  if (removed.status !== 0) {
    process.exit(removed.status ?? 1);
  }
}

const addArgs = [
  "mcp",
  "add",
  options.name,
  "--env",
  `LOCAL_VISION_BASE_URL=${options.baseUrl}`,
  "--env",
  `LOCAL_VISION_MODEL=${options.model}`,
  "--env",
  "LOCAL_VISION_TIMEOUT_MS=120000",
];
if (!isLoopback(options.baseUrl)) {
  addArgs.push("--env", "LOCAL_VISION_ALLOW_REMOTE=1");
}
addArgs.push("--", process.execPath, serverPath);

const added = runCodex(addArgs);
if (added.status !== 0) {
  process.exit(added.status ?? 1);
}

const configHome = process.env.CODEX_HOME ?? "~/.codex";
console.log(`
Registered '${options.name}' for CODEX_HOME=${configHome}.

For a text-only primary provider, also copy the root keys from:
  ${path.join(repoRoot, "templates", "text-only-primary-config.toml")}

Place them before the first [table] in the active config.toml, start a new
Codex session, and run /mcp to confirm the server is connected.

Check LM Studio and the configured model with:
  node ${path.join(repoRoot, "scripts", "doctor.mjs")}
`);
