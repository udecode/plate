---
'plitejs': patch
---

Admit same-lineage, same-version persisted named envelopes across additive schema fingerprint changes in `createEditor` and `tx.value.replace` while failing closed with a schema mismatch error on any lossy fit repair, set canonicalization takeover, unique-value rewrite, lost authored member, dropped record, or validation failure. Keep derived schemas and `History.fromJSON` exact, skip fingerprint-only write-back churn in `openWorkspace` when document content is unchanged, and classify non-wildcard required named roots and preserve-mode property additions as `migration-required` in `diffEditorSchemaContracts`.
