#!/usr/bin/env node

import { spawn } from "node:child_process";
import { access } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const serverPath = path.join(repoRoot, "server", "server.mjs");

function usage() {
  console.log(`Check the Local Vision Router environment

Usage:
  node scripts/doctor.mjs [--image /absolute/path/image.jpg] [options]

Options:
  --base-url URL   Default: http://127.0.0.1:1234/v1
  --model MODEL    Default: qwen3.5-4b-mlx
  --image PATH     Run an end-to-end image inspection
  --prompt TEXT    Prompt used with --image
  --allow-remote   Permit a non-loopback endpoint
  -h, --help       Show this help`);
}

function parseArgs(argv) {
  const options = {
    baseUrl:
      process.env.LOCAL_VISION_BASE_URL ?? "http://127.0.0.1:1234/v1",
    model: process.env.LOCAL_VISION_MODEL ?? "qwen3.5-4b-mlx",
    image: undefined,
    prompt: "Describe the main subject and any clearly visible text.",
    allowRemote: process.env.LOCAL_VISION_ALLOW_REMOTE === "1",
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
    if (["--base-url", "--model", "--image", "--prompt"].includes(arg)) {
      const value = argv[index + 1];
      if (!value) throw new Error(`${arg} requires a value`);
      index += 1;
      if (arg === "--base-url") options.baseUrl = value;
      if (arg === "--model") options.model = value;
      if (arg === "--image") options.image = value;
      if (arg === "--prompt") options.prompt = value;
      continue;
    }
    throw new Error(`unknown option: ${arg}`);
  }
  return options;
}

function modelsUrl(baseUrl) {
  const url = new URL(baseUrl);
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/models`;
  return url;
}

function isLoopback(baseUrl) {
  return new Set(["127.0.0.1", "::1", "localhost"]).has(
    new URL(baseUrl).hostname,
  );
}

async function requestJson(url) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(10_000),
  });
  const payload = await response.json();
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  return payload;
}

async function callMcp(imagePath, prompt, options) {
  const child = spawn(process.execPath, [serverPath], {
    env: {
      ...process.env,
      LOCAL_VISION_BASE_URL: options.baseUrl,
      LOCAL_VISION_MODEL: options.model,
      LOCAL_VISION_ALLOW_REMOTE: options.allowRemote ? "1" : "0",
    },
    stdio: ["pipe", "pipe", "pipe"],
  });

  const lines = readline.createInterface({ input: child.stdout });
  const pending = new Map();
  lines.on("line", (line) => {
    try {
      const message = JSON.parse(line);
      const waiter = pending.get(message.id);
      if (waiter) {
        pending.delete(message.id);
        waiter.resolve(message);
      }
    } catch {
      // The MCP server must never write non-JSON data to stdout.
    }
  });

  let requestId = 0;
  const request = (method, params = {}) => {
    requestId += 1;
    const id = requestId;
    const result = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`MCP request timed out: ${method}`));
      }, 130_000);
      pending.set(id, {
        resolve: (message) => {
          clearTimeout(timeout);
          resolve(message);
        },
      });
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    return result;
  };

  try {
    await request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "local-vision-doctor", version: "0.1.0" },
    });
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
    );
    const response = await request("tools/call", {
      name: "describe_image",
      arguments: { image_path: imagePath, prompt },
    });
    return response.result;
  } finally {
    child.kill();
    lines.close();
  }
}

let options;
try {
  options = parseArgs(process.argv.slice(2));
  if (!isLoopback(options.baseUrl) && !options.allowRemote) {
    throw new Error(
      "remote endpoint blocked; pass --allow-remote only if image transmission is intentional",
    );
  }
} catch (error) {
  console.error(`doctor: ${error.message}`);
  process.exit(2);
}

try {
  const major = Number.parseInt(process.versions.node.split(".")[0], 10);
  if (major < 20) {
    throw new Error(`Node.js 20+ is required; found ${process.version}`);
  }
  console.log(`PASS Node.js ${process.version}`);

  const payload = await requestJson(modelsUrl(options.baseUrl));
  const modelIds = Array.isArray(payload?.data)
    ? payload.data.map((entry) => entry?.id).filter(Boolean)
    : [];
  if (!modelIds.includes(options.model)) {
    throw new Error(
      `model '${options.model}' is not visible at ${modelsUrl(options.baseUrl)}`,
    );
  }
  console.log(`PASS model '${options.model}' is visible`);

  if (options.image) {
    if (!path.isAbsolute(options.image)) {
      throw new Error("--image must be an absolute path");
    }
    await access(options.image);
    const result = await callMcp(options.image, options.prompt, options);
    const text = result?.content?.[0]?.text;
    if (result?.isError || typeof text !== "string" || !text.trim()) {
      throw new Error(text || "MCP image check returned no text");
    }
    console.log("PASS end-to-end MCP image inspection");
    console.log(text);
  } else {
    console.log("SKIP image round trip; pass --image /absolute/path/image.jpg");
  }
} catch (error) {
  console.error(`FAIL ${error.message}`);
  process.exit(1);
}
