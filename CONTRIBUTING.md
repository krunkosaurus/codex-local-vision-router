# Contributing

Requirements:

- Node.js 20 or newer
- no runtime npm dependencies
- no credentials, local paths, model files, or user images in fixtures

Before opening a pull request:

```bash
npm run check
npm test
```

Keep MCP stdout strictly JSON-RPC. Diagnostics belong on stderr and must not
contain image bytes, prompts, credentials, or complete provider responses.
