---
'platejs': patch
---

- Fix `.rels`-only VBA macro and ActiveX quarantine detection and preserve single-row and single-column DOCX tables in `platejs/workspace/migrator`
- Remove unused internal helper and constant exports from `platejs/workspace/migrator` (`readMigrationArchiveSafe`, `parseStrictFrontmatterLocal`, `classifyFrontmatterCloudSafeStrict`, `emitStrictFrontmatter`, `sanitizeMigratedSegment`, `sanitizeMigratedVaultPath`, `resolveMigrationLimits`, `decodeHtmlXmlEntities`, `normalizeUrlForCheck`, `scanMigrationXmlSafe`, `isDangerousCsvFormulaCell`, `sanitizeCsvExportCell`, `parseCsvTable`, `redactDlpText`, `DEFAULT_MIGRATION_LIMITS`, `HARD_MAX_ZIP_NESTING_DEPTH`, `DEFAULT_MIGRATION_DLP_DETECTORS`, and `DEFAULT_MIGRATION_CLOUD_SAFE_POLICY`)
