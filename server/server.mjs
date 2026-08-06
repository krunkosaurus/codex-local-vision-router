#!/usr/bin/env node

import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

const SERVER_NAME = "codex-local-vision-router";
const SERVER_VERSION = "0.1.0";
const TOOL_NAME = "describe_image";

const BASE_URL =
  process.env.LOCAL_VISION_BASE_URL ?? "http://127.0.0.1:1234/v1";
const MODEL = process.env.LOCAL_VISION_MODEL ?? "qwen3.5-4b-mlx";
const API_KEY = process.env.LOCAL_VISION_API_KEY;
const ALLOW_REMOTE = process.env.LOCAL_VISION_ALLOW_REMOTE === "1";
const REQUEST_TIMEOUT_MS = readPositiveInteger(
  "LOCAL_VISION_TIMEOUT_MS",
  120_000,
);
const MAX_IMAGE_BYTES = readPositiveInteger(
  "LOCAL_VISION_MAX_IMAGE_BYTES",
  50 * 1024 * 1024,
);
const MAX_OUTPUT_TOKENS = readPositiveInteger(
  "LOCAL_VISION_MAX_OUTPUT_TOKENS",
  4_096,
);
const MAX_ANSWER_CHARS = readPositiveInteger(
  "LOCAL_VISION_MAX_ANSWER_CHARS",
  2_000,
);

const MIME_BY_EXTENSION = new Map([
  [".avif", "image/avif"],
  [".gif", "image/gif"],
  [".jpeg", "image/jpeg"],
  [".jpg", "image/jpeg"],
  [".png", "image/png"],
  [".webp", "image/webp"],
]);

const TOOL_DEFINITION = {
  name: TOOL_NAME,
  title: "Describe a local image",
  description:
    "Inspect a local image with a vision model served by LM Studio or another OpenAI-compatible endpoint. Returns text only, making it suitable for a text-only primary model.",
  inputSchema: {
    type: "object",
    properties: {
      image_path: {
        type: "string",
        minLength: 1,
        description:
          "Absolute path to a local PNG, JPEG, WebP, GIF, or AVIF file",
      },
      prompt: {
        type: "string",
        minLength: 1,
        maxLength: 8_000,
        description:
          "Focused visual question. Defaults to a general description when omitted.",
      },
    },
    required: ["image_path"],
    additionalProperties: false,
  },
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
};

const SERVER_INSTRUCTIONS =
  "Use describe_image whenever Codex needs to inspect a local image. Pass an absolute path and a focused question. The tool sends pixels to the configured vision endpoint and returns plain text, keeping image blocks away from a text-only primary provider. In text-only sessions, do not use Codex's built-in view_image tool or attach images directly.";

function readPositiveInteger(name, fallback) {
  const rawValue = process.env[name];
  if (rawValue === undefined) {
    return fallback;
  }

  const parsed = Number.parseInt(rawValue, 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return parsed;
}

function chatCompletionsUrl() {
  const url = new URL(BASE_URL);
  const localHostnames = new Set(["127.0.0.1", "::1", "localhost"]);
  if (!localHostnames.has(url.hostname) && !ALLOW_REMOTE) {
    throw new Error(
      "remote vision endpoints are disabled; set LOCAL_VISION_ALLOW_REMOTE=1 to opt in",
    );
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("LOCAL_VISION_BASE_URL must use http or https");
  }

  url.pathname = `${url.pathname.replace(/\/+$/, "")}/chat/completions`;
  return url;
}

function textContent(value) {
  if (typeof value === "string" && value.trim()) {
    return value.trim();
  }
  if (!Array.isArray(value)) {
    return "";
  }
  return value
    .filter((part) => part?.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n")
    .trim();
}

function parseStructuredAnswer(candidate) {
  if (typeof candidate !== "string" || !candidate.trim()) {
    return "";
  }

  const trimmed = candidate.trim();
  const variants = [trimmed];
  const objectStart = trimmed.indexOf("{");
  const objectEnd = trimmed.lastIndexOf("}");
  if (objectStart >= 0 && objectEnd > objectStart) {
    variants.push(trimmed.slice(objectStart, objectEnd + 1));
  }

  for (const variant of variants) {
    try {
      const parsed = JSON.parse(variant);
      if (typeof parsed?.answer === "string" && parsed.answer.trim()) {
        return parsed.answer.trim();
      }
    } catch {
      // Try the next candidate.
    }
  }
  return "";
}

function extractAnswer(message) {
  const visibleText = textContent(message?.content);
  const structuredVisible = parseStructuredAnswer(visibleText);
  if (structuredVisible) {
    return structuredVisible;
  }
  if (visibleText && !visibleText.startsWith("{")) {
    return visibleText;
  }

  // Some Qwen packages always open a hidden reasoning block. Structured output
  // constrains that block to {"answer":"..."}, allowing us to extract only the
  // answer without returning hidden reasoning.
  for (const reasoningField of [
    message?.reasoning_content,
    message?.reasoning,
  ]) {
    const answer = parseStructuredAnswer(reasoningField);
    if (answer) {
      return answer;
    }
  }
  return "";
}

function safeApiError(payload, status) {
  const raw =
    payload?.error?.message ?? payload?.message ?? `HTTP ${String(status)}`;
  return String(raw).replace(/\s+/g, " ").slice(0, 500);
}

// Cleared after the first successful unconstrained fallback so later calls
// skip the doomed structured attempt.
let structuredOutputSupported = true;

function isStructuredOutputParseFailure(payload) {
  const message = payload?.error?.message ?? payload?.message;
  return typeof message === "string" && message.includes("Failed to parse");
}

async function inspectImage(imagePath, prompt) {
  if (!path.isAbsolute(imagePath)) {
    throw new Error("image_path must be an absolute local path");
  }

  const canonicalPath = await realpath(imagePath);
  const imageStat = await stat(canonicalPath);
  if (!imageStat.isFile()) {
    throw new Error("image_path does not point to a regular file");
  }
  if (imageStat.size === 0) {
    throw new Error("image file is empty");
  }
  if (imageStat.size > MAX_IMAGE_BYTES) {
    throw new Error(
      `image exceeds the ${Math.floor(MAX_IMAGE_BYTES / 1024 / 1024)} MB limit`,
    );
  }

  const extension = path.extname(canonicalPath).toLowerCase();
  const mimeType = MIME_BY_EXTENSION.get(extension);
  if (!mimeType) {
    throw new Error(
      "unsupported image extension; use PNG, JPEG, WebP, GIF, or AVIF",
    );
  }

  const imageBytes = await readFile(canonicalPath);
  const dataUrl = `data:${mimeType};base64,${imageBytes.toString("base64")}`;
  const headers = { "content-type": "application/json" };
  if (API_KEY) {
    headers.authorization = `Bearer ${API_KEY}`;
  }

  const baseRequest = {
    model: MODEL,
    messages: [
      {
        role: "system",
        content:
          "You are a precise visual inspector. Answer only with requested visual findings. Distinguish visible evidence from uncertainty. Transcribe visible text exactly when asked. Be concise unless exhaustive detail is explicitly requested.",
      },
      {
        role: "user",
        content: [
          {
            type: "text",
            text:
              prompt ??
              "Describe the image accurately, including the main subject, composition, visible text, and uncertainty.",
          },
          {
            type: "image_url",
            image_url: { url: dataUrl },
          },
        ],
      },
    ],
    temperature: 0,
    max_tokens: MAX_OUTPUT_TOKENS,
    stream: false,
  };
  const structuredRequest = {
    ...baseRequest,
    response_format: {
      type: "json_schema",
      json_schema: {
        name: "vision_answer",
        strict: true,
        schema: {
          type: "object",
          properties: {
            answer: {
              type: "string",
              minLength: 1,
              maxLength: MAX_ANSWER_CHARS,
            },
          },
          required: ["answer"],
          additionalProperties: false,
        },
      },
    },
  };

  async function postVision(requestBody) {
    const response = await fetch(chatCompletionsUrl(), {
      method: "POST",
      headers,
      body: JSON.stringify(requestBody),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const rawBody = await response.text();
    let payload;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      throw new Error(
        `vision endpoint returned HTTP ${response.status} with a non-JSON body`,
      );
    }
    return { response, payload };
  }

  let { response, payload } = structuredOutputSupported
    ? await postVision(structuredRequest)
    : await postVision(baseRequest);

  if (
    structuredOutputSupported &&
    !response.ok &&
    isStructuredOutputParseFailure(payload)
  ) {
    // Some llama.cpp builds 500 with "Failed to parse input" when a
    // json_schema response_format collides with the model's reasoning
    // parser. Retry unconstrained; extractAnswer handles plain text.
    ({ response, payload } = await postVision(baseRequest));
    if (response.ok) {
      structuredOutputSupported = false;
    }
  }

  if (!response.ok) {
    throw new Error(
      `vision endpoint rejected the request: ${safeApiError(payload, response.status)}`,
    );
  }

  const choice = payload?.choices?.[0];
  const answer = extractAnswer(choice?.message);
  if (!answer) {
    const finishReason = choice?.finish_reason ?? "unknown";
    const reasoningTokens =
      payload?.usage?.completion_tokens_details?.reasoning_tokens;
    const tokenDetail =
      reasoningTokens === undefined
        ? ""
        : `, reasoning_tokens=${String(reasoningTokens)}`;
    throw new Error(
      `vision endpoint returned no usable answer (finish_reason=${finishReason}${tokenDetail})`,
    );
  }

  return `Vision model: ${MODEL}\n\n${answer}`;
}

function toolFailure(error) {
  const message =
    error instanceof Error ? error.message : "unknown local vision failure";
  return {
    isError: true,
    content: [{ type: "text", text: `Local vision error: ${message}` }],
  };
}

async function callTool(params) {
  if (params?.name !== TOOL_NAME) {
    return toolFailure(`unknown tool: ${String(params?.name)}`);
  }

  const args = params?.arguments;
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    return toolFailure("tool arguments must be an object");
  }
  if (typeof args.image_path !== "string" || !args.image_path.trim()) {
    return toolFailure("image_path is required");
  }
  if (
    args.prompt !== undefined &&
    (typeof args.prompt !== "string" ||
      args.prompt.length < 1 ||
      args.prompt.length > 8_000)
  ) {
    return toolFailure("prompt must contain 1 to 8000 characters");
  }

  try {
    const text = await inspectImage(args.image_path, args.prompt);
    return { content: [{ type: "text", text }] };
  } catch (error) {
    return toolFailure(error);
  }
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function sendResult(id, result) {
  send({ jsonrpc: "2.0", id, result });
}

function sendError(id, code, message) {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

async function handleMessage(message) {
  const hasId = Object.hasOwn(message, "id");
  const id = hasId ? message.id : null;

  if (message?.jsonrpc !== "2.0" || typeof message.method !== "string") {
    if (hasId) {
      sendError(id, -32600, "Invalid Request");
    }
    return;
  }

  switch (message.method) {
    case "initialize":
      sendResult(id, {
        protocolVersion:
          message.params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        instructions: SERVER_INSTRUCTIONS,
      });
      return;
    case "notifications/initialized":
    case "notifications/cancelled":
      return;
    case "ping":
      sendResult(id, {});
      return;
    case "tools/list":
      sendResult(id, { tools: [TOOL_DEFINITION] });
      return;
    case "tools/call":
      sendResult(id, await callTool(message.params));
      return;
    default:
      if (hasId) {
        sendError(id, -32601, `Method not found: ${message.method}`);
      }
  }
}

let inputBuffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  inputBuffer += chunk;
  while (true) {
    const newlineIndex = inputBuffer.indexOf("\n");
    if (newlineIndex < 0) {
      break;
    }

    const line = inputBuffer.slice(0, newlineIndex).trim();
    inputBuffer = inputBuffer.slice(newlineIndex + 1);
    if (!line) {
      continue;
    }

    let message;
    try {
      message = JSON.parse(line);
    } catch {
      sendError(null, -32700, "Parse error");
      continue;
    }
    void handleMessage(message).catch((error) => {
      const detail =
        error instanceof Error ? error.message : "internal server error";
      if (Object.hasOwn(message, "id")) {
        sendError(message.id, -32603, detail);
      }
    });
  }
});

process.stdin.resume();
