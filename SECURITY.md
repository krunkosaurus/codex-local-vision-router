# Security and privacy

## Image access

The MCP tool reads the exact local image path passed by Codex. It accepts only
regular files with PNG, JPEG, WebP, GIF, or AVIF extensions and enforces a size
limit.

Only use the tool with trusted Codex sessions and models. A model with tool
access can request any readable image whose absolute path it knows.

## Network boundary

The default endpoint is loopback-only:

```text
http://127.0.0.1:1234/v1
```

The server rejects non-loopback endpoints unless
`LOCAL_VISION_ALLOW_REMOTE=1` is set. Enabling a remote endpoint means image
contents and the visual prompt are transmitted to that service.

## Logging and credentials

The server does not log image data, prompts, or model responses. An optional
`LOCAL_VISION_API_KEY` is read from the environment and used as a bearer token;
never commit it to `.env`, plugin manifests, examples, or shell history.

Errors are intentionally bounded and do not include request bodies.

## Reporting

Use a private GitHub Security Advisory for vulnerabilities that could expose
local files, credentials, prompts, or image contents.
