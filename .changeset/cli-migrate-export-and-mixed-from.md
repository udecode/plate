---
'@platejs/cli': patch
---

- Add `--export <name>` to `plate migrate run` (default `EditorMigrations`) while keeping static single-export bundling.
- Allow mixed raw and persisted envelope files in one `plate migrate run --from <version>` run, matching `migrateDocument` raw-fallback behavior.
- Include `legacy` and `mapRanges` guidance in the `plate migrate new` migration template.
