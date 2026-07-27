import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const serverPath = path.join(repoRoot, "server", "server.mjs");
const tinyPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

function startMcp(env) {
  const child = spawn(process.execPath, [serverPath], {
    env: { ...process.env, ...env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const lines = readline.createInterface({ input: child.stdout });
  const pending = new Map();
  const stderr = [];

  child.stderr.on("data", (chunk) => stderr.push(String(chunk)));
  lines.on("line", (line) => {
    const message = JSON.parse(line);
    const waiter = pending.get(message.id);
    if (waiter) {
      pending.delete(message.id);
      waiter(message);
    }
  });

  let nextId = 0;
  const request = (method, params = {}) => {
    nextId += 1;
    const id = nextId;
    const response = new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error(`timeout waiting for ${method}`)),
        5_000,
      );
      pending.set(id, (message) => {
        clearTimeout(timeout);
        resolve(message);
      });
    });
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`,
    );
    return response;
  };

  return {
    child,
    lines,
    request,
    notify(method, params = {}) {
      child.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`,
      );
    },
    async close() {
      child.kill();
      lines.close();
      await new Promise((resolve) => child.once("exit", resolve));
      assert.equal(stderr.join(""), "");
    },
  };
}

async function initialize(client) {
  const response = await client.request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test-client", version: "1.0.0" },
  });
  client.notify("notifications/initialized");
  return response;
}

test("lists and calls describe_image with a text-only result", async () => {
  let capturedRequest;
  const api = http.createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      capturedRequest = {
        method: request.method,
        url: request.url,
        body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
      };
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          choices: [
            {
              finish_reason: "stop",
              message: {
                content: "",
                reasoning_content: JSON.stringify({
                  answer: "A small test image with the heading Example.",
                }),
              },
            },
          ],
          usage: {
            completion_tokens_details: { reasoning_tokens: 20 },
          },
        }),
      );
    });
  });
  await new Promise((resolve) => api.listen(0, "127.0.0.1", resolve));
  const address = api.address();
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "local-vision-test-"));
  const imagePath = path.join(tempDir, "fixture.png");
  await writeFile(imagePath, tinyPng);

  const client = startMcp({
    LOCAL_VISION_BASE_URL: `http://127.0.0.1:${address.port}/v1`,
    LOCAL_VISION_MODEL: "test-vision-model",
  });

  try {
    const initialized = await initialize(client);
    assert.equal(initialized.result.serverInfo.name, "codex-local-vision-router");
    assert.match(initialized.result.instructions, /text-only primary provider/);

    const listed = await client.request("tools/list");
    assert.deepEqual(
      listed.result.tools.map((tool) => tool.name),
      ["describe_image"],
    );

    const called = await client.request("tools/call", {
      name: "describe_image",
      arguments: {
        image_path: imagePath,
        prompt: "Read the heading.",
      },
    });
    assert.equal(called.result.isError, undefined);
    assert.equal(
      called.result.content[0].text,
      "Vision model: test-vision-model\n\nA small test image with the heading Example.",
    );
    assert.doesNotMatch(called.result.content[0].text, new RegExp(tempDir));

    assert.equal(capturedRequest.method, "POST");
    assert.equal(capturedRequest.url, "/v1/chat/completions");
    assert.equal(capturedRequest.body.model, "test-vision-model");
    assert.equal(
      capturedRequest.body.messages[1].content[0].text,
      "Read the heading.",
    );
    assert.match(
      capturedRequest.body.messages[1].content[1].image_url.url,
      /^data:image\/png;base64,/,
    );
    assert.equal(
      capturedRequest.body.response_format.json_schema.schema.properties.answer
        .maxLength,
      2_000,
    );
  } finally {
    await client.close();
    await new Promise((resolve) => api.close(resolve));
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("rejects relative paths without contacting the endpoint", async () => {
  const client = startMcp({
    LOCAL_VISION_BASE_URL: "http://127.0.0.1:9/v1",
    LOCAL_VISION_MODEL: "test-vision-model",
  });

  try {
    await initialize(client);
    const called = await client.request("tools/call", {
      name: "describe_image",
      arguments: { image_path: "relative.png" },
    });
    assert.equal(called.result.isError, true);
    assert.match(called.result.content[0].text, /absolute local path/);
  } finally {
    await client.close();
  }
});

test("blocks remote endpoints unless explicitly allowed", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "local-vision-test-"));
  const imagePath = path.join(tempDir, "fixture.png");
  await writeFile(imagePath, tinyPng);
  const client = startMcp({
    LOCAL_VISION_BASE_URL: "https://vision.invalid/v1",
    LOCAL_VISION_MODEL: "test-vision-model",
    LOCAL_VISION_ALLOW_REMOTE: "0",
  });

  try {
    await initialize(client);
    const called = await client.request("tools/call", {
      name: "describe_image",
      arguments: { image_path: imagePath },
    });
    assert.equal(called.result.isError, true);
    assert.match(called.result.content[0].text, /remote vision endpoints/);
  } finally {
    await client.close();
    await rm(tempDir, { recursive: true, force: true });
  }
});
