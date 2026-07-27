---
name: local-vision-router
description: Inspect local PNG, JPEG, WebP, GIF, or AVIF images through the local_vision MCP server and return text to Codex. Use when Codex must describe an image, analyze a screenshot, perform visual QA, or read visible text while the primary model/provider is text-only or cannot safely accept input_image content.
---

# Local Vision Router

Use `local_vision.describe_image` as the only pixel-reading tool in a text-only
primary-model session. The tool sends the local image to the configured vision
endpoint and returns a bounded plain-text observation.

## Workflow

1. Resolve the requested image to an absolute local path.
2. Call `local_vision.describe_image` with `image_path` and a focused `prompt`.
3. Use the returned text as visual evidence in the answer.
4. State uncertainty when the vision response is ambiguous.

For a general inspection, request the main subject, composition, visible text,
and uncertainty. For OCR, request exact transcription and preserve line breaks.
For UI review, request layout, states, errors, clipping, contrast, and alignment.

## Text-only boundary

- Do not call Codex's built-in `view_image` tool in a text-only session.
- Do not attach or embed image data in the primary model request.
- If no absolute path is available, ask the user to save the image locally and
  provide its path.
- Never infer details absent from the tool response.

## Failures

- If the endpoint is unavailable, tell the user to start its local server and
  load the configured vision model.
- If the tool reports a relative path, retry only after resolving an absolute
  path.
- If the primary session already contains an incompatible image block, start a
  new session rather than resuming the poisoned history.
