# Publish this repository to GitHub

The repository contains no required credentials, user-specific paths, model
weights, generated images, or session logs.

## Review before publishing

```bash
npm test
npm run check
git status --short
git grep -nE '(BEGIN (RSA|OPENSSH|EC) PRIVATE KEY|api[_-]?key|bearer|token)'
```

Inspect the full file list:

```bash
git ls-files
```

Do not add:

- `.env`
- any `.codex*` profile or `config.toml`
- Codex session/history databases
- LM Studio model files
- screenshots or user images
- local `config.toml` files
- API keys or bearer tokens

## Create the repository

With GitHub CLI:

```bash
git add .
git commit -m "Initial local vision router"
gh repo create codex-local-vision-router \
  --public \
  --source=. \
  --remote=origin \
  --push
```

Without GitHub CLI:

1. Create an empty repository on GitHub.
2. Copy its remote URL.
3. Run:

```bash
git add .
git commit -m "Initial local vision router"
git branch -M main
git remote add origin <repository-url>
git push -u origin main
```

Publishing is an external action. Review the staged diff and repository
visibility before pushing.
