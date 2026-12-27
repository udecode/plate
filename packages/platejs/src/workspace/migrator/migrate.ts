import { sha256HexSync } from '../../internal/edge-crypto';
import { compareStrings, digestJson } from '../values';
import { exportMigratedVaultZip } from './archive';
import {
  applyCloudSafeFrontmatterTag,
  emitStrictFrontmatter,
} from './cloud-safe';
import { redactDlpText, scanMigrationDlpMatches } from './dlp';
import { sanitizeAndRewriteDocBody } from './pipeline-links';
import { type StagedAsset, stageNormalizedWorkspace } from './pipeline-stage';
import { UTF8_ENCODER, resolveMigrationLimits } from './policy';
import { inferMimeTypeFromPath } from './sources';
import { materializeMigrationTables } from './tables';
import {
  DEFAULT_MIGRATION_DLP_DETECTORS,
  type LossFidelityEntry,
  type MigrateWorkspaceOptions,
  type MigratedAsset,
  type MigratedDocument,
  type MigrationArtifactManifestEntry,
  type MigrationDlpDetector,
  type MigrationLinkRewrite,
  type MigrationReport,
  type NormalizedWorkspaceInput,
  type QuarantineFinding,
} from './types';

/** Builds a deterministic vault and migration report from normalized documents, tables and assets. */
export async function migrateNormalizedWorkspace(
  input: NormalizedWorkspaceInput,
  options?: MigrateWorkspaceOptions,
  precomputed?: Readonly<{
    inputSha256?: string;
    ledger?: LossFidelityEntry[];
    quarantine?: QuarantineFinding[];
  }>
): Promise<MigrationReport> {
  const limits = resolveMigrationLimits(options?.limits);
  const csvFormulaPolicy = options?.csvFormulaPolicy ?? 'neutralize';
  const dlpDetectors = options?.dlpDetectors ?? DEFAULT_MIGRATION_DLP_DETECTORS;
  const dlpAction =
    options?.dlpAction ??
    (options?.autoTagCloudSafeOnDlp === false ? 'redact' : 'auto-tag-private');
  const cloudSafePolicy = options?.cloudSafePolicy;
  const createdAt = (options?.now ? options.now() : new Date()).toISOString();

  const ledger: LossFidelityEntry[] = [...(precomputed?.ledger ?? [])];
  const quarantine: QuarantineFinding[] = [...(precomputed?.quarantine ?? [])];
  const usedPaths = new Set<string>();

  // Steps 1-2: Allocate deterministic vault paths and stage docs + assets
  const workspace = stageNormalizedWorkspace({
    cloudSafePolicy,
    dlpDetectors,
    input,
    ledger,
    limits,
    quarantine,
    usedPaths,
  });

  // Step 3: Materialize Records Tables (typed columns + row-notes + .base YAML + CWE-1236)
  const { records, rowNoteDocs } = materializeMigrationTables({
    cloudSafePolicy,
    csvFormulaPolicy,
    dlpAction,
    dlpDetectors,
    input,
    ledger,
    limits,
    quarantine,
    usedPaths,
  });

  // Step 4: Rewrite Links, Sanitize XSS/SSRF, Scan DLP & Enforce CloudSafe Monotonicity
  const resolvedLinks: Array<{
    fromDoc: string;
    target: string;
    toDoc: string;
  }> = [];
  const brokenLinks: Array<{ fromDoc: string; target: string }> = [];
  const ambiguousLinks: Array<{
    candidates: readonly string[];
    fromDoc: string;
    target: string;
  }> = [];
  const documents: MigratedDocument[] = [];

  for (const staged of workspace.stagedDocs) {
    const docRewrittenLinks: MigrationLinkRewrite[] = [];
    const docAssets = new Set<string>();

    let body = sanitizeAndRewriteDocBody({
      ambiguousLinks,
      brokenLinks,
      docAssets,
      docRewrittenLinks,
      ledger,
      quarantine,
      resolvedLinks,
      staged,
      workspace,
    });

    // Emit strict frontmatter (namespacing user properties that collide with CloudSafe policy keys)
    const initialEmitted = emitStrictFrontmatter(staged.frontmatter, body, {
      cloudSafePolicy,
      namespaceImportedPolicyKeys: true,
    });
    let finalMarkdown = initialEmitted.markdown;
    let finalFields = initialEmitted.fields;

    // Scan FULL emitted text (frontmatter + body) for DLP matches
    const dlpMatches = scanMigrationDlpMatches(finalMarkdown, dlpDetectors);
    if (dlpMatches.length > 0) {
      staged.isPrivate = true;
      if (!staged.cloudSafeReasons.includes('dlp-auto-tag')) {
        staged.cloudSafeReasons.push('dlp-auto-tag');
      }
      const byDetector = new Map<MigrationDlpDetector, number[]>();
      for (const m of dlpMatches) {
        const list = byDetector.get(m.detector) ?? [];
        list.push(m.start);
        byDetector.set(m.detector, list);
      }
      for (const [detector, offsets] of byDetector.entries()) {
        quarantine.push({
          action:
            dlpAction === 'redact'
              ? 'redacted'
              : dlpAction === 'block'
                ? 'blocked'
                : 'auto-tagged-private',
          category: 'dlp-pii',
          code: `migration-dlp-${detector}`,
          count: offsets.length,
          detector,
          offsets: offsets.slice(0, 8),
          sourcePath: staged.sourcePath,
          targetPath: staged.vaultPath,
        });
      }
      ledger.push({
        category: 'dlp',
        code: 'migration-dlp-cloudsafe-tagged',
        detail: `Detected ${dlpMatches.length} sensitive DLP match(es); applied CloudSafe private protection.`,
        severity: 'quarantined',
        sourcePath: staged.sourcePath,
        targetPath: staged.vaultPath,
      });

      if (dlpAction === 'redact' || dlpAction === 'block') {
        body =
          dlpAction === 'redact'
            ? redactDlpText(body, scanMigrationDlpMatches(body, dlpDetectors))
            : '> [!warning] Document quarantined due to DLP policy match.';
        const reEmitted = emitStrictFrontmatter(staged.frontmatter, body, {
          cloudSafePolicy,
          namespaceImportedPolicyKeys: true,
        });
        finalMarkdown = reEmitted.markdown;
        finalFields = reEmitted.fields;
      }
    }

    // Apply CloudSafe tagging whenever source was denied/malformed OR DLP hit triggered
    if (staged.isPrivate) {
      const tagged = applyCloudSafeFrontmatterTag(finalMarkdown, {
        cloudSafePolicy,
        reason: staged.cloudSafeReasons[0] ?? 'dlp-auto-tag',
      });
      finalMarkdown = tagged.markdown;
      finalFields = tagged.fields;
    }

    // Propagate privacy to every referenced asset (blocks cloud R2 re-hosting of private assets)
    for (const assetPath of docAssets) {
      const assetObj = workspace.assetBySourcePath.get(assetPath.toLowerCase());
      if (assetObj) {
        assetObj.referencedByDocs.add(staged.vaultPath);
        if (staged.isPrivate) {
          assetObj.referencedByPrivateDocs.add(staged.vaultPath);
          assetObj.cloudSafePrivate = true;
        }
      }
    }

    // Register any external URLs referenced by this doc as assets needing re-hosting (unless doc is private)
    for (const extUrl of staged.externalAssetUrls) {
      const existing = workspace.assetBySourcePath.get(extUrl.toLowerCase());
      if (existing) {
        existing.referencedByDocs.add(staged.vaultPath);
        if (staged.isPrivate) {
          existing.referencedByPrivateDocs.add(staged.vaultPath);
          existing.cloudSafePrivate = true;
          existing.rehostRequired = false;
        }
      } else {
        const sha256 = sha256HexSync(extUrl);
        const extAsset: StagedAsset = {
          cloudSafePrivate: staged.isPrivate,
          externalUrl: extUrl,
          mimeType: inferMimeTypeFromPath(extUrl),
          referencedByDocs: new Set([staged.vaultPath]),
          referencedByPrivateDocs: staged.isPrivate
            ? new Set([staged.vaultPath])
            : new Set(),
          rehostRequired: !staged.isPrivate,
          sha256,
          sizeBytes: 0,
          sourcePath: extUrl,
          vaultPath: `assets/external-${sha256.slice(0, 12)}.bin`,
        };
        workspace.stagedAssets.push(extAsset);
        workspace.assetBySourcePath.set(extUrl.toLowerCase(), extAsset);
      }
    }

    documents.push({
      assets: [...docAssets].sort(compareStrings),
      body,
      cloudSafe: {
        private: staged.isPrivate,
        reasons: [...staged.cloudSafeReasons],
      },
      externalAssetUrls: [...staged.externalAssetUrls].sort(compareStrings),
      frontmatter: finalFields,
      markdown: finalMarkdown,
      rewrittenLinks: docRewrittenLinks,
      sha256: sha256HexSync(finalMarkdown),
      sourceId: staged.sourceId,
      sourcePath: staged.sourcePath,
      title: staged.title,
      vaultPath: staged.vaultPath,
    });
  }

  for (const rowDoc of rowNoteDocs) {
    documents.push(rowDoc);
  }

  // Step 5: Optional AI Enricher (strictly POST-CloudSafe; skips ALL private docs & tables; re-scans outputs)
  if (options?.aiEnricher) {
    const publicDocs = documents.filter((d) => !d.cloudSafe.private);
    const publicRecords = records.filter((r) => !r.cloudSafe.private);
    const enrichment = await options.aiEnricher({
      ambiguousLinks,
      brokenLinks,
      publicDocuments: publicDocs,
      publicRecords,
    });

    if (enrichment.frontmatterPatches) {
      for (let i = 0; i < documents.length; i += 1) {
        const doc = documents[i];
        // Hard CloudSafe invariant: never mutate private docs via AI
        if (doc.cloudSafe.private) continue;
        const patch = enrichment.frontmatterPatches[doc.vaultPath];
        if (!patch) continue;
        const merged = { ...doc.frontmatter, ...patch };
        const reEmitted = emitStrictFrontmatter(merged, doc.body, {
          cloudSafePolicy,
          namespaceImportedPolicyKeys: true,
        });
        const postHits = scanMigrationDlpMatches(
          reEmitted.markdown,
          dlpDetectors
        );
        let finalMd = reEmitted.markdown;
        let finalFm = reEmitted.fields;
        let nowPrivate = false;
        const reasons: string[] = [];
        if (postHits.length > 0) {
          nowPrivate = true;
          reasons.push('dlp-auto-tag');
          const tagged = applyCloudSafeFrontmatterTag(finalMd, {
            cloudSafePolicy,
            reason: 'dlp-auto-tag',
          });
          finalMd = tagged.markdown;
          finalFm = tagged.fields;
        }
        documents[i] = {
          ...doc,
          cloudSafe: { private: nowPrivate, reasons },
          frontmatter: finalFm,
          markdown: finalMd,
          sha256: sha256HexSync(finalMd),
        };
      }
    }
  }

  documents.sort((a, b) => compareStrings(a.vaultPath, b.vaultPath));
  records.sort((a, b) => compareStrings(a.basePath, b.basePath));

  const finalAssets: MigratedAsset[] = workspace.stagedAssets
    .map((a) => ({
      ...(a.bytes ? { bytes: a.bytes } : {}),
      cloudSafePrivate: a.cloudSafePrivate,
      ...(a.externalUrl ? { externalUrl: a.externalUrl } : {}),
      mimeType: a.mimeType,
      referencedByDocs: [...a.referencedByDocs].sort(compareStrings),
      referencedByPrivateDocs: [...a.referencedByPrivateDocs].sort(
        compareStrings
      ),
      rehostRequired: a.rehostRequired && !a.cloudSafePrivate,
      sha256: a.sha256,
      sizeBytes: a.sizeBytes,
      sourcePath: a.sourcePath,
      vaultPath: a.vaultPath,
    }))
    .sort((a, b) => compareStrings(a.vaultPath, b.vaultPath));

  const manifest: MigrationArtifactManifestEntry[] = [];
  for (const d of documents) {
    manifest.push({
      cloudSafePrivate: d.cloudSafe.private,
      kind: 'document',
      path: d.vaultPath,
      sha256: d.sha256,
      sizeBytes: UTF8_ENCODER.encode(d.markdown).byteLength,
    });
  }
  for (const r of records) {
    manifest.push({
      cloudSafePrivate: r.cloudSafe.private,
      kind: 'base',
      path: r.basePath,
      sha256: r.sha256,
      sizeBytes: UTF8_ENCODER.encode(r.baseYaml).byteLength,
    });
  }
  for (const a of finalAssets) {
    manifest.push({
      cloudSafePrivate: a.cloudSafePrivate,
      kind: 'asset',
      path: a.vaultPath,
      sha256: a.sha256,
      sizeBytes: a.sizeBytes,
    });
  }
  manifest.sort((a, b) => compareStrings(a.path, b.path));

  const lossCount = ledger.filter((e) => e.severity === 'loss').length;
  const warningCount = ledger.filter((e) => e.severity === 'warning').length;
  const quarantinedCount = quarantine.reduce((sum, q) => sum + q.count, 0);
  const dlpHitCount = quarantine
    .filter((q) => q.category === 'dlp-pii')
    .reduce((sum, q) => sum + q.count, 0);
  const cloudSafePrivateCount =
    documents.filter((d) => d.cloudSafe.private).length +
    records.filter((r) => r.cloudSafe.private).length;

  const fidelityScore = Math.max(
    0,
    Math.min(
      100,
      100 - lossCount * 8 - warningCount * 2 - brokenLinks.length * 4
    )
  );

  const inputSha256 =
    precomputed?.inputSha256 ??
    digestJson({
      docs: input.documents.map((d) => ({
        body: d.body,
        path: d.sourcePath,
        title: d.title,
      })),
      source: input.source,
      tables: (input.tables ?? []).map((t) => ({
        name: t.name,
        rows: t.rows,
      })),
    });
  const ledgerSha256 = digestJson({ ledger, quarantine });
  const manifestSha256 = digestJson(manifest);

  const partialReport: MigrationReport = {
    assets: finalAssets,
    cloudSafePrivateCount,
    createdAt,
    dlpHitCount,
    documents,
    fidelityScore,
    inputSha256,
    ledger,
    ledgerSha256,
    linkGraph: {
      ambiguous: ambiguousLinks,
      broken: brokenLinks,
      resolved: resolvedLinks,
    },
    manifest,
    manifestSha256,
    outputSha256: '',
    quarantine,
    records,
    source: input.source,
    stats: {
      assetsCount: finalAssets.length,
      brokenLinks: brokenLinks.length,
      documentsCount: documents.length,
      lossCount,
      quarantinedCount,
      recordTablesCount: records.length,
      rewrittenLinks: resolvedLinks.length,
      warningCount,
    },
  };

  const zipBytes = exportMigratedVaultZip(partialReport);
  const outputSha256 = sha256HexSync(zipBytes);

  return Object.freeze({
    ...partialReport,
    outputSha256,
  });
}
