# Plate CLI (`@platejs/cli`)

Runtime-first CLI for Plate v54: run migration codemods, three-way sync copied shadcn Plate UI components, sync coding-agent skill bundles, run Plate Business security CI (`plate verify`), synchronize package dependencies, run document migrations, and optionally generate editor schema contracts.

- [Documentation](https://beta.platejs.org/docs)
- [Upgrade to v54](https://beta.platejs.org/docs/migration-v54)
- [Plate Verify CI](https://beta.platejs.org/docs/business/verify)
- [GitHub](https://github.com/udecode/plate)
- [Discord](https://discord.gg/mAZRuBzGM3)

## Install

Run on demand without installing:

```bash
npx @platejs/cli@beta --help
```

Or add as a dev dependency to run `plate` locally:

```bash
npm install -D @platejs/cli@beta
```

## Commands

### `plate codemod [transform] [path]`

Run automated Plate migration codemods (`v53-to-v54`).

```bash
npx @platejs/cli@beta codemod v53-to-v54 --dry
npx @platejs/cli@beta codemod v53-to-v54 src/
npx @platejs/cli@beta codemod v53-to-v54 src/ --json
```

Flags: `--dry`, `--print`, `--json`, `--force`, `-y, --yes`, `--no-install`, `--no-package-json`, `--cwd <path>`.

`--json` implies non-interactive mode, routes package manager install output to stderr so stdout contains one parseable JSON summary (with `diagnostics` and `packageJson` changes), and cannot be combined with `--print`.

### `plate sync [items...]`

Three-way sync copied shadcn Plate UI registry files while keeping local edits, auto-merging disjoint changes and writing review patches when upstream and local changes overlap.

```bash
npx @platejs/cli@beta sync @plate/callout
npx @platejs/cli@beta sync --diff --check
```

Flags: `--registry <url>`, `--registry-dir <path>`, `--style <name>`, `--token-env <name>`, `--dir <path>`, `--state-file <path>`, `--review-dir <path>`, `--diff`, `--accept`, `--check`, `--dry-run`, `--json`, `--cwd <path>`.

### `plate skills sync`

Download and SHA-256 verify signed `SkillBundleV1` coding-agent skill bundles into `.agents/skills`.

```bash
npx @platejs/cli@beta skills sync --registry https://api.platejs.org/skills/pro --token-env PLATE_API_KEY
```

Flags: `--registry <url>` (required), `--token-env <name>`, `--dir <path>`, `--skills <names>`, `--check`, `--dry-run`, `--json`, `--cwd <path>`.

### `plate verify [args...]`

Run Plate Business zero-PII security and fuzzing CI (37 available security checks across 4 packs and 6 suites: `editor`, `sync-security`, `ai-sandbox`, `records-security`, `browser-editor`, and `browser-ime`). Forwards all arguments verbatim to a local `plate-verify` executable in `node_modules/.bin` or `PATH`. When `plate-verify` is not installed locally and `PLATE_VERIFY_KEY` is set, downloads, SHA-256 and Ed25519 verifies, caches, and executes the signed `plate-verify` bundle while exposing `@platejs/cli`'s bundled `esbuild` for TypeScript entrypoints.

Run `npx @platejs/cli@beta verify --help` for full suite and option details, inspect a [live Red PR and SARIF alert](https://github.com/udecode/plate-verify-demo/pull/1), or run via `udecode/plate-verify-action@v1` ([Plate Verify CI docs](https://beta.platejs.org/docs/business/verify)).

```bash
PLATE_VERIFY_KEY=$PLATE_API_KEY npx @platejs/cli@beta verify --suite auto
```

### `plate deps [package-specifier] [target-version]`

Synchronize matching package dependencies in `package.json` to their latest or specified version.

```bash
npx @platejs/cli@beta deps platejs --latest --install
```

Flags: `-i, --install`, `-y, --yes`, `-L, --latest`, `-c, --cwd <path>`, `-s, --silent`.

### `plate migrate`

Scaffold a new typed schema migration or migrate stored JSON documents to the current schema.

```bash
npx @platejs/cli@beta migrate new rename-callout --entry src/editor.ts
npx @platejs/cli@beta migrate run data/*.json --entry src/editor.ts --check
npx @platejs/cli@beta migrate run data/*.json --entry src/editor.ts --write
```

Flags on `migrate run`: `--entry <path>`, `--export <name>` (default `EditorMigrations`), `--from <version|current>`, `--stdin`, `--check`, `--write`.

### `plate generate [entries...]`

Optional: generate exact TypeScript types and schema contracts for one or more editor modules (defaults to `src/editor.ts`). Each target module must export a single nonempty Plate plugin tuple (not an `editor` instance).

```bash
npx @platejs/cli@beta generate src/editor.ts
npx @platejs/cli@beta generate --check
```

## License

[MIT](https://github.com/udecode/plate/blob/main/LICENSE)
