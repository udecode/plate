import { sha256HexSync } from '../../internal/edge-crypto';
import { classifyFrontmatterCloudSafeStrict } from './cloud-safe';
import { scanMigrationDlpMatches } from './dlp';
import {
  allocateUniqueVaultPath,
  normalizeLookupKey,
  sanitizeMigratedVaultPath,
} from './paths';
import { type ResolvedMigrationLimits, UTF8_DECODER_LENIENT } from './policy';
import { inferMimeTypeFromPath } from './sources';
import type {
  LossFidelityEntry,
  MigrationCloudSafePolicy,
  MigrationDlpDetector,
  NormalizedWorkspaceInput,
  QuarantineFinding,
  StrictFrontmatterScalar,
} from './types';

export type StagedDoc = {
  aliases: string[];
  body: string;
  cloudSafeReasons: string[];
  externalAssetUrls: Set<string>;
  frontmatter: Record<string, StrictFrontmatterScalar>;
  isPrivate: boolean;
  rawMarkdown?: string;
  sourceId?: string;
  sourcePath: string;
  title: string;
  vaultPath: string;
};

export type StagedAsset = {
  bytes?: Uint8Array;
  cloudSafePrivate: boolean;
  externalUrl?: string;
  mimeType: string;
  referencedByDocs: Set<string>;
  referencedByPrivateDocs: Set<string>;
  rehostRequired: boolean;
  sha256: string;
  sizeBytes: number;
  sourcePath: string;
  vaultPath: string;
};

export type StagedWorkspace = Readonly<{
  assetByBaseName: Map<string, StagedAsset>;
  assetBySourcePath: Map<string, StagedAsset>;
  docByLookupKey: Map<string, StagedDoc[]>;
  docBySourceId: Map<string, StagedDoc>;
  stagedAssets: StagedAsset[];
  stagedDocs: StagedDoc[];
}>;

export function stageNormalizedWorkspace(params: {
  cloudSafePolicy?: MigrationCloudSafePolicy;
  dlpDetectors: readonly MigrationDlpDetector[];
  input: NormalizedWorkspaceInput;
  ledger: LossFidelityEntry[];
  limits: ResolvedMigrationLimits;
  quarantine: QuarantineFinding[];
  usedPaths: Set<string>;
}): StagedWorkspace {
  const {
    cloudSafePolicy,
    dlpDetectors,
    input,
    ledger,
    limits,
    quarantine,
    usedPaths,
  } = params;

  const stagedDocs: StagedDoc[] = [];
  const docBySourceId = new Map<string, StagedDoc>();
  const docByLookupKey = new Map<string, StagedDoc[]>();

  const registerLookup = (key: string, doc: StagedDoc) => {
    const norm = normalizeLookupKey(key);
    if (!norm) return;
    const list = docByLookupKey.get(norm) ?? [];
    if (!list.includes(doc)) {
      list.push(doc);
      docByLookupKey.set(norm, list);
    }
  };

  const limitedDocs = input.documents.slice(0, limits.maxDocs);
  if (input.documents.length > limits.maxDocs) {
    ledger.push({
      category: 'format',
      code: 'migration-max-docs-truncated',
      detail: `Truncated ${input.documents.length - limits.maxDocs} documents past maxDocs (${limits.maxDocs}).`,
      severity: 'loss',
      sourcePath: '(workspace)',
    });
  }

  for (const src of limitedDocs) {
    const baseDesired = sanitizeMigratedVaultPath(`${src.title}.md`, {
      defaultExt: '.md',
      prefixDir: 'docs',
    });
    const alloc = allocateUniqueVaultPath(baseDesired, usedPaths);
    if (alloc.collided) {
      ledger.push({
        category: 'path',
        code: 'migration-path-collision-disambiguated',
        detail: `Disambiguated colliding path "${baseDesired}" to "${alloc.path}".`,
        severity: 'info',
        sourcePath: src.sourcePath,
        targetPath: alloc.path,
      });
    }

    // Check raw input bytes/frontmatter BEFORE conversion for monotonic CloudSafe preservation
    const cloudSafeReasons: string[] = [];
    let isPrivate = false;
    if (src.rawMarkdown) {
      const rawCheck = classifyFrontmatterCloudSafeStrict(
        src.rawMarkdown,
        cloudSafePolicy
      );
      if (!rawCheck.ok) {
        isPrivate = true;
        cloudSafeReasons.push(
          rawCheck.reason === 'frontmatter-malformed'
            ? 'source-frontmatter-malformed'
            : 'source-cloudsafe-preserved'
        );
      }
    }

    const fm: Record<string, StrictFrontmatterScalar> = {
      ...src.frontmatter,
      source: input.source,
      title: src.title,
    };
    if (src.sourceId) fm.source_id = src.sourceId;
    if (src.tags && src.tags.length > 0 && !fm.tags) fm.tags = [...src.tags];
    if (src.created && !fm.created) fm.created = src.created;
    if (src.updated && !fm.updated) fm.updated = src.updated;

    const staged: StagedDoc = {
      aliases: [...(src.aliases ?? [])],
      body: src.body,
      cloudSafeReasons,
      externalAssetUrls: new Set(src.externalAssetUrls),
      frontmatter: fm,
      isPrivate,
      rawMarkdown: src.rawMarkdown,
      sourceId: src.sourceId,
      sourcePath: src.sourcePath,
      title: src.title,
      vaultPath: alloc.path,
    };
    stagedDocs.push(staged);
    if (src.sourceId) {
      docBySourceId.set(src.sourceId.toLowerCase(), staged);
    }
    registerLookup(src.title, staged);
    registerLookup(src.sourcePath.split('/').pop() ?? src.sourcePath, staged);
    registerLookup(src.sourcePath, staged);
    for (const a of staged.aliases) registerLookup(a, staged);
  }

  const stagedAssets: StagedAsset[] = [];
  const assetBySourcePath = new Map<string, StagedAsset>();
  const assetByBaseName = new Map<string, StagedAsset>();

  for (const srcAsset of (input.assets ?? []).slice(0, limits.maxAssets)) {
    const assetBytes = srcAsset.bytes;
    if (assetBytes && assetBytes.byteLength > limits.maxAssetBytes) {
      ledger.push({
        category: 'asset',
        code: 'migration-asset-exceeds-limit',
        detail: `Skipped asset exceeding maxAssetBytes (${limits.maxAssetBytes}).`,
        severity: 'warning',
        sourcePath: srcAsset.sourcePath,
      });
      continue;
    }
    const desired = sanitizeMigratedVaultPath(srcAsset.sourcePath, {
      prefixDir: 'assets',
    });
    const alloc = allocateUniqueVaultPath(desired, usedPaths);
    const sha = assetBytes
      ? sha256HexSync(assetBytes)
      : sha256HexSync(srcAsset.externalUrl ?? srcAsset.sourcePath);
    let cloudSafePrivate = false;

    // Scan text-like assets (.txt, .csv, .svg, .pem, .json) for DLP hits
    if (
      assetBytes &&
      /\.(txt|csv|svg|pem|json|md|xml|env)$/i.test(srcAsset.sourcePath)
    ) {
      const assetText = UTF8_DECODER_LENIENT.decode(assetBytes);
      const hits = scanMigrationDlpMatches(assetText, dlpDetectors);
      if (hits.length > 0) {
        cloudSafePrivate = true;
        quarantine.push({
          action: 'auto-tagged-private',
          category: 'dlp-pii',
          code: 'migration-asset-dlp-private',
          count: hits.length,
          detector: hits[0].detector,
          offsets: hits.slice(0, 8).map((h) => h.start),
          sourcePath: srcAsset.sourcePath,
          targetPath: alloc.path,
        });
      }
    }

    const staged: StagedAsset = {
      bytes: assetBytes,
      cloudSafePrivate,
      externalUrl: srcAsset.externalUrl,
      mimeType: srcAsset.mimeType ?? inferMimeTypeFromPath(alloc.path),
      referencedByDocs: new Set<string>(),
      referencedByPrivateDocs: new Set<string>(),
      rehostRequired: Boolean(srcAsset.externalUrl && !assetBytes),
      sha256: sha,
      sizeBytes: assetBytes?.byteLength ?? 0,
      sourcePath: srcAsset.sourcePath,
      vaultPath: alloc.path,
    };
    stagedAssets.push(staged);
    assetBySourcePath.set(srcAsset.sourcePath.toLowerCase(), staged);
    assetBySourcePath.set(alloc.path.toLowerCase(), staged);
    const base = (
      srcAsset.sourcePath.split('/').pop() ?? srcAsset.sourcePath
    ).toLowerCase();
    if (!assetByBaseName.has(base)) assetByBaseName.set(base, staged);
  }

  return {
    assetByBaseName,
    assetBySourcePath,
    docByLookupKey,
    docBySourceId,
    stagedAssets,
    stagedDocs,
  };
}
