import { sha256HexSync } from '../../internal/edge-crypto';
import { compareStrings, utf8ByteLength } from '../../internal/engine-kit';
import { exportMigratedVaultZip } from './archive';
import { writeNote } from './cloud-safe';
import {
  DLP_OUTCOME,
  DLP_REASON,
  redactDlp,
  scanMigrationDlpMatches,
  toDlpFinding,
} from './dlp';
import { type LinkGraphDraft, rewriteDocBody } from './pipeline-links';
import {
  type StagedAsset,
  type StagedDoc,
  type StagedWorkspace,
  stageNormalizedWorkspace,
} from './pipeline-stage';
import { digestJson, resolveMigrationLimits } from './policy';
import { inferMimeTypeFromPath } from './sources';
import { materializeMigrationTables } from './tables';
import {
  DEFAULT_MIGRATION_DLP_DETECTORS,
  type LossFidelityEntry,
  type MigrateWorkspaceOptions,
  type MigratedAsset,
  type MigratedDocument,
  type MigratedRecordTable,
  type MigrationAiEnricher,
  type MigrationArtifactManifestEntry,
  type MigrationDlpDetector,
  type MigrationReport,
  type MigrationRun,
  type NormalizedWorkspaceInput,
  type QuarantineFinding,
  type StrictFrontmatterScalar,
} from './types';

const BLOCKED_BODY =
  '> [!warning] Document quarantined due to DLP policy match.';

/**
 * Writes the file of a note. One with a secret in it becomes private, and `redact` and `block` take the secret out. A
 * secret that is still in the finished file, such as one that starts in a setting and ends in the text, blocks the note.
 */
function writeDoc(
  fields: Readonly<Record<string, StrictFrontmatterScalar>>,
  source: string,
  privateReasons: readonly string[],
  {
    sourcePath,
    vaultPath,
  }: Readonly<{ sourcePath: string; vaultPath: string }>,
  { cloudSafePolicy, dlpAction, dlpDetectors, redact, ...log }: MigrationRun
) {
  const write = (from: typeof fields, body: string, reason?: string) => {
    const note = { body, ...writeNote(from, body, cloudSafePolicy, reason) };
    const matches = scanMigrationDlpMatches(note.markdown, dlpDetectors);
    return { matches, note };
  };
  const reasons = [...privateReasons];
  let { matches, note } = write(fields, source);
  const found = matches;
  let action = DLP_OUTCOME[dlpAction];
  if (found.length > 0) reasons.push(DLP_REASON);
  if (reasons.length > 0) {
    const isBlocked = found.length > 0 && dlpAction === 'block';
    const body = isBlocked ? BLOCKED_BODY : redact(source);
    ({ matches, note } = write(redact(fields), body, reasons[0]));
    if (matches.length > 0 && dlpAction !== 'auto-tag-private') {
      action = 'blocked';
      ({ note } = write({}, BLOCKED_BODY, reasons[0]));
    }
  }
  const place = { sourcePath, targetPath: vaultPath };
  for (const detector of new Set(found.map((match) => match.detector))) {
    log.quarantine.push(
      toDlpFinding(
        found.filter((match) => match.detector === detector),
        { action, code: `migration-dlp-${detector}`, ...place }
      )
    );
  }
  if (found.length > 0) {
    log.ledger.push({
      category: 'dlp',
      code: 'migration-dlp-cloudsafe-tagged',
      detail: `Detected ${found.length} sensitive DLP match(es); applied CloudSafe private protection.`,
      severity: 'quarantined',
      ...place,
    });
  }
  return { ...note, cloudSafe: { private: reasons.length > 0, reasons } };
}

/** The file on another server that a note shows. It gets a place in the vault for when somebody fetches it. */
function stageExternalAsset(
  url: string,
  { assets, assetsByPath }: StagedWorkspace
): StagedAsset {
  const known = assetsByPath.get(url.toLowerCase());
  if (known) return known;
  const sha256 = sha256HexSync(url);
  const asset: StagedAsset = {
    externalUrl: url,
    isPrivate: false,
    mimeType: inferMimeTypeFromPath(url),
    referencedByDocs: new Set(),
    referencedByPrivateDocs: new Set(),
    sha256,
    sourcePath: url,
    vaultPath: `assets/external-${sha256.slice(0, 12)}.bin`,
  };
  assets.push(asset);
  assetsByPath.set(url.toLowerCase(), asset);
  return asset;
}

/** Turns a staged note into its final file. All that a private note shows becomes private too. */
function finishDoc(
  doc: StagedDoc,
  workspace: StagedWorkspace,
  graph: LinkGraphDraft,
  run: MigrationRun
): MigratedDocument {
  const { externalAssetUrls, source, vaultPath } = doc;
  const { sourceId, sourcePath, title } = source;
  const rewritten = rewriteDocBody(doc, workspace, graph, run);
  const written = writeDoc(
    doc.frontmatter,
    rewritten.body,
    doc.privateReasons,
    { sourcePath, vaultPath },
    run
  );
  const externalAssets = [...externalAssetUrls].map((url) =>
    stageExternalAsset(url, workspace)
  );
  for (const asset of [...rewritten.assets, ...externalAssets]) {
    asset.referencedByDocs.add(vaultPath);
    if (!written.cloudSafe.private) continue;
    asset.referencedByPrivateDocs.add(vaultPath);
    asset.isPrivate = true;
  }
  return {
    ...written,
    assets: rewritten.assets
      .map((asset) => asset.vaultPath)
      .sort(compareStrings),
    externalAssetUrls: [...externalAssetUrls].sort(compareStrings),
    rewrittenLinks: run.redact(rewritten.rewrittenLinks),
    sourceId,
    sourcePath,
    title: run.redact(title),
    vaultPath,
  };
}

/** Lets an AI step add settings to public notes. It never sees a private one, and its output is scanned again. */
async function enrichDocuments(
  enrich: MigrationAiEnricher,
  documents: readonly MigratedDocument[],
  records: readonly MigratedRecordTable[],
  graph: LinkGraphDraft,
  run: MigrationRun
): Promise<readonly MigratedDocument[]> {
  const { frontmatterPatches = {} } = await enrich({
    ambiguousLinks: graph.ambiguous,
    brokenLinks: graph.broken,
    publicDocuments: documents.filter((doc) => !doc.cloudSafe.private),
    publicRecords: records.filter((record) => !record.cloudSafe.private),
  });
  return documents.map((doc) => {
    const patch = frontmatterPatches[doc.vaultPath];
    if (!patch || doc.cloudSafe.private) return doc;
    const fields = { ...doc.frontmatter, ...patch };
    return { ...doc, ...writeDoc(fields, doc.body, [], doc, run) };
  });
}

const toMigratedAsset = (asset: StagedAsset): MigratedAsset => {
  const { bytes, externalUrl, isPrivate } = asset;
  return {
    ...(bytes ? { bytes } : {}),
    cloudSafePrivate: isPrivate,
    ...(externalUrl ? { externalUrl } : {}),
    mimeType: asset.mimeType,
    referencedByDocs: [...asset.referencedByDocs].sort(compareStrings),
    referencedByPrivateDocs: [...asset.referencedByPrivateDocs].sort(
      compareStrings
    ),
    rehostRequired: Boolean(externalUrl && !bytes && !isPrivate),
    sha256: asset.sha256,
    sizeBytes: bytes?.byteLength ?? 0,
    sourcePath: asset.sourcePath,
    vaultPath: asset.vaultPath,
  };
};

function toManifest(
  documents: readonly MigratedDocument[],
  records: readonly MigratedRecordTable[],
  assets: readonly MigratedAsset[]
): readonly MigrationArtifactManifestEntry[] {
  const entries: MigrationArtifactManifestEntry[] = [
    ...documents.map((doc) => ({
      cloudSafePrivate: doc.cloudSafe.private,
      kind: 'document' as const,
      path: doc.vaultPath,
      sha256: doc.sha256,
      sizeBytes: utf8ByteLength(doc.markdown),
    })),
    ...records.map((record) => ({
      cloudSafePrivate: record.cloudSafe.private,
      kind: 'base' as const,
      path: record.basePath,
      sha256: record.sha256,
      sizeBytes: utf8ByteLength(record.baseYaml),
    })),
    ...assets.map((asset) => ({
      cloudSafePrivate: asset.cloudSafePrivate,
      kind: 'asset' as const,
      path: asset.vaultPath,
      sha256: asset.sha256,
      sizeBytes: asset.sizeBytes,
    })),
  ];
  return entries.sort((a, b) => compareStrings(a.path, b.path));
}

const sumCounts = (findings: readonly QuarantineFinding[]): number =>
  findings.reduce((sum, { count }) => sum + count, 0);

/** Builds a deterministic vault and migration report from normalized documents, tables and assets. */
export async function migrateNormalizedWorkspace(
  input: NormalizedWorkspaceInput,
  options: MigrateWorkspaceOptions = {},
  precomputed: Readonly<{
    inputSha256?: string;
    ledger?: LossFidelityEntry[];
    quarantine?: QuarantineFinding[];
  }> = {}
): Promise<MigrationReport> {
  const detectors: readonly MigrationDlpDetector[] =
    options.dlpDetectors ?? DEFAULT_MIGRATION_DLP_DETECTORS;
  const isTagged = options.autoTagCloudSafeOnDlp !== false;
  const dlpAction =
    options.dlpAction ?? (isTagged ? 'auto-tag-private' : 'redact');
  const redact = <T>(value: T) =>
    dlpAction === 'auto-tag-private'
      ? value
      : (redactDlp(value, detectors) as T);
  const run: MigrationRun = {
    cloudSafePolicy: options.cloudSafePolicy,
    csvFormulaPolicy: options.csvFormulaPolicy ?? 'neutralize',
    dlpAction,
    dlpDetectors: detectors,
    input,
    ledger: [...(precomputed.ledger ?? [])],
    limits: resolveMigrationLimits(options.limits),
    quarantine: [...(precomputed.quarantine ?? [])],
    redact,
    usedPaths: new Set(),
  };
  const createdAt = (options.now?.() ?? new Date()).toISOString();

  const workspace = stageNormalizedWorkspace(run);
  const { records, rowNotes } = materializeMigrationTables(run);
  const links: LinkGraphDraft = { ambiguous: [], broken: [], resolved: [] };
  const finished = [
    ...workspace.docs.map((doc) => finishDoc(doc, workspace, links, run)),
    ...rowNotes,
  ];
  const graph = redact(links);
  const enriched = options.aiEnricher
    ? await enrichDocuments(options.aiEnricher, finished, records, graph, run)
    : finished;

  const documents = [...enriched].sort((a, b) =>
    compareStrings(a.vaultPath, b.vaultPath)
  );
  records.sort((a, b) => compareStrings(a.basePath, b.basePath));
  const assets = workspace.assets
    .map(toMigratedAsset)
    .sort((a, b) => compareStrings(a.vaultPath, b.vaultPath));
  const manifest = toManifest(documents, records, assets);

  // The vault has a copy of these, and a broken link or a path can quote a secret.
  const { ledger, quarantine } = redact({
    ledger: run.ledger,
    quarantine: run.quarantine,
  });
  const lossCount = ledger.filter((e) => e.severity === 'loss').length;
  const warningCount = ledger.filter((e) => e.severity === 'warning').length;
  const penalty = lossCount * 8 + warningCount * 2 + graph.broken.length * 4;
  const inputSha256 =
    precomputed.inputSha256 ??
    digestJson({
      docs: input.documents.map(({ body, sourcePath, title }) => ({
        body,
        path: sourcePath,
        title,
      })),
      source: input.source,
      tables: (input.tables ?? []).map(({ name, rows }) => ({ name, rows })),
    });
  const report: MigrationReport = {
    assets,
    cloudSafePrivateCount: [...documents, ...records].filter(
      (item) => item.cloudSafe.private
    ).length,
    createdAt,
    dlpHitCount: sumCounts(
      quarantine.filter((finding) => finding.category === 'dlp-pii')
    ),
    documents,
    fidelityScore: Math.max(0, 100 - penalty),
    inputSha256,
    ledger,
    ledgerSha256: digestJson({ ledger, quarantine }),
    linkGraph: graph,
    manifest,
    manifestSha256: digestJson(manifest),
    outputSha256: '',
    quarantine,
    records,
    source: input.source,
    stats: {
      assetsCount: assets.length,
      brokenLinks: graph.broken.length,
      documentsCount: documents.length,
      lossCount,
      quarantinedCount: sumCounts(quarantine),
      recordTablesCount: records.length,
      rewrittenLinks: graph.resolved.length,
      warningCount,
    },
  };
  return Object.freeze({
    ...report,
    outputSha256: sha256HexSync(exportMigratedVaultZip(report)),
  });
}
