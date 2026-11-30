---
'plitejs': patch
---

- Validate, copy, and freeze `SelectionApi.text` output symmetrically with `SelectionApi.nodes`
- Tighten `LocationApi.{isPath,isPoint,isRange}`, `PathApi.isPath`, `PointApi.isPoint`, and `RangeApi.isRange` to reject sparse arrays, malformed indices/offsets, `Span` passed as `Path`, and cross-root ranges
- Exclude `NodeSelection` from `useElementSelected({ mode: 'collapsed' })`
- Prevent `NodeSelection` replacement, deletion, and cut from removing or shifting grid cells out of rows
- Fix Shadow DOM probe latch recovery, refused parked-export recording, named-root anchor/unhang handling, and move internal `EditorTargetRuntime`/`TargetFreshnessRequest` types from the root barrel to `plitejs/internal`
