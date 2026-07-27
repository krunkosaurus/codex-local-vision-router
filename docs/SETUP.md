# Detailed setup for a text-only Codex provider

## Contents

1. [Understand the boundary](#1-understand-the-boundary)
2. [Prepare LM Studio](#2-prepare-lm-studio)
3. [Check the model](#3-check-the-model)
4. [Register the MCP server](#4-register-the-mcp-server)
5. [Configure the text-only Codex profile](#5-configure-the-text-only-codex-profile)
6. [Verify a new session](#6-verify-a-new-session)
7. [Troubleshooting](#7-troubleshooting)

## 1. Understand the boundary

Codex does not select a separate model for its built-in `view_image` tool.
Instead, this project adds a new MCP tool:

```text
local_vision.describe_image
```

The main model chooses and calls that tool. The MCP server sends the image to
the local vision model and returns text. The main provider never receives an
`input_image` block.

## 2. Prepare LM Studio

Install LM Studio and download a vision-capable model. This project was tested
with
[TracNetwork/Qwen3.5-4B-4bit-mlx](https://huggingface.co/TracNetwork/Qwen3.5-4B-4bit-mlx).
A 4B model is appropriate for basic screenshot understanding, layout
description, general object recognition, and moderate OCR. Larger models
usually improve difficult OCR, small details, charts, and ambiguous scenes.

In LM Studio:

1. Load the model.
2. Set an adequate context length; 8192 is a practical starting point.
3. Open **Developer** and start the server.
4. Keep the server bound to loopback unless LAN access is intentional.

LM Studio reported the tested model as `qwen3.5-4b-mlx`. The server-facing ID
does not have to match the Hugging Face repository name, so copy the exact ID
shown by `/v1/models`.

## 3. Check the model

From the repository:

```bash
node scripts/doctor.mjs \
  --base-url http://127.0.0.1:1234/v1 \
  --model qwen3.5-4b-mlx
```

Expected:

```text
PASS Node.js ...
PASS model 'qwen3.5-4b-mlx' is visible
SKIP image round trip ...
```

Run a pixel-level test:

```bash
node scripts/doctor.mjs \
  --model qwen3.5-4b-mlx \
  --image /absolute/path/to/test.png
```

## 4. Register the MCP server

The installer uses the active `CODEX_HOME`. This matters when the custom
provider is isolated behind a wrapper.

macOS or Linux:

```bash
CODEX_HOME="$HOME/.codex-custom" \
  node scripts/register.mjs \
  --base-url http://127.0.0.1:1234/v1 \
  --model qwen3.5-4b-mlx
```

PowerShell:

```powershell
$env:CODEX_HOME = "$HOME\.codex-custom"
node .\scripts\register.mjs `
  --base-url http://127.0.0.1:1234/v1 `
  --model qwen3.5-4b-mlx
```

Inspect the result:

```bash
CODEX_HOME="$HOME/.codex-custom" codex mcp get local_vision
```

## 5. Configure the text-only Codex profile

Open the active `config.toml`. Add the following before its first `[table]`:

```toml
tools_view_image = false
developer_instructions = """
For local image inspection, call local_vision.describe_image with an absolute
image path and a focused prompt. Never call Codex's built-in view_image tool in
this text-only environment. Do not attach or embed images in the primary model
request. Treat the tool's plain-text response as the visual observation.
"""
```

Why both settings:

- `tools_view_image = false` removes the incompatible built-in path.
- The durable instruction tells the primary model which replacement tool to
  call.
- The MCP server's own initialization instructions repeat the boundary.

If a custom model catalog is already used, explicitly set the primary model's
`input_modalities` to `["text"]`. Do not create a model catalog merely by
copying private prompts or provider metadata from another installation.

## 6. Verify a new session

Start a completely new session. Codex builds instructions and MCP availability
at session startup.

Run:

```text
/mcp
```

Confirm `local_vision` and `describe_image` are present.

Then:

```text
Use local_vision.describe_image on /absolute/path/to/test.png.
Identify the largest visible heading and summarize the layout.
```

A successful result begins with:

```text
Vision model: <configured model>
```

## 7. Troubleshooting

### `invalid JSON request` on every message

The current session may already contain an image content item rejected by the
primary provider. Start a new session. Continuing or resuming the poisoned
history will replay the incompatible item.

### MCP server is missing

Verify the same `CODEX_HOME` is used for registration and launch:

```bash
CODEX_HOME="$HOME/.codex-custom" codex mcp list
```

Restart Codex after registration.

### Model is not visible

Check LM Studio:

```bash
curl http://127.0.0.1:1234/v1/models
```

Use the exact returned model ID.

### No usable answer

Some reasoning model packages spend output tokens before producing visible
content. This router requests bounded structured output and can extract the
answer from LM Studio's separated reasoning field without returning hidden
reasoning. If the failure persists, increase
`LOCAL_VISION_MAX_OUTPUT_TOKENS`, try a more focused prompt, or use a
non-reasoning vision model.

### Remote endpoint blocked

This is intentional. If sending images to that endpoint is acceptable, register
with:

```bash
node scripts/register.mjs \
  --base-url https://vision.example.com/v1 \
  --allow-remote
```

Review [../SECURITY.md](../SECURITY.md) first.
