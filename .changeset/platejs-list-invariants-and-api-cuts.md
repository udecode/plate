---
'platejs': patch
---

- Remove `LIST_PRESETS`, `ListPreset`, `ListPresetId`, `LIST_STYLE_SCHEMES`, `createListLevels`, and `formatListOrdinal` from `platejs`; keep `ListLevel`, `ListLevels`, `ListStyleScheme`, `ListMarker`, `defaultLevelStyles`, `read.marker`, `read.ordinal`, and `set({ levels })`. **Migration:** Pass plain `ListStyleScheme` objects to `defaultLevelStyles`, plain `ListLevels` records to `list.update.set({ levels })`, and read formatted labels from `list.read.marker(...)`. Copy preset definitions into your toolbar UI if needed.
- Fix live and detached compound list marker updates when ancestors are deleted, restyled, reconfigured, or separated by intervening items, and refresh DOM markers when `defaultLevelStyles` changes.
- Scope `list.update.set({ levels })` to matching `(listId, listType)` runs, clear stale `listLevels` on cross-kind conversions, rebase `%N` compound labels on paste, and preserve explicit list styles across HTML, Markdown, and DOCX codecs.
- Fix `BaseIndentPlugin` list-family detection, named-root cleanup, lock checks, and stranded paragraph-indent resets.
