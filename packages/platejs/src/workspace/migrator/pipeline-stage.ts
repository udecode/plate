import { sha256HexSync } from '../../internal/edge-crypto';
import { classifyFrontmatterCloudSafeStrict } from './cloud-safe';
import { scanMigrationDlpMatches, toDlpFinding } from './dlp';
import {
  allocateUniqueVaultPath,
  baseNameOf,
  normalizeLookupKey,
  sanitizeMigratedVaultPath,
} from './paths';
import { UTF8_DECODER_LENIENT } from './policy';
import { inferMimeTypeFromPath } from './sources';
import type {
  MigrationRun,
  NormalizedSourceAsset,
  NormalizedSourceDocument,
  StrictFrontmatterScalar,
} from './types';

/** A note that has its place in the vault, but still its old links. */
export type StagedDoc = Readonly<{
  externalAssetUrls: Set<string>;
  frontmatter: Readonly<Record<string, StrictFrontmatterScalar>>;
  /** Why the note is private. A note without a reason is public. */
  privateReasons: string[];
  source: NormalizedSourceDocument;
  vaultPath: string;
}>;

export type StagedAsset = Readonly<{
  bytes?: Uint8Array;
  externalUrl?: string;
  mimeType: string;
  referencedByDocs: Set<string>;
  referencedByPrivateDocs: Set<string>;
  sha256: string;
  sourcePath: string;
  vaultPath: string;
}> & { isPrivate: boolean };

export type StagedWorkspace = Readonly<{
  assets: StagedAsset[];
  assetsByName: Map<string, StagedAsset>;
  /** By the old path, the new path or the address, in lower case. */
  assetsByPath: Map<string, StagedAsset>;
  docs: readonly StagedDoc[];
  docsById: ReadonlyMap<string, StagedDoc>;
  docsByName: ReadonlyMap<string, readonly StagedDoc[]>;
}>;

function stageDoc(
  source: NormalizedSourceDocument,
  run: MigrationRun
): StagedDoc {
  const { created, rawMarkdown, sourceId, sourcePath, title, updated } = source;
  const { tags = [] } = source;
  const wanted = sanitizeMigratedVaultPath(`${run.redact(title)}.md`, {
    defaultExt: '.md',
    prefixDir: 'docs',
  });
  const { collided, path } = allocateUniqueVaultPath(wanted, run.usedPaths);
  if (collided) {
    run.ledger.push({
      category: 'path',
      code: 'migration-path-collision-disambiguated',
      detail: `Disambiguated colliding path "${wanted}" to "${path}".`,
      severity: 'info',
      sourcePath,
      targetPath: path,
    });
  }

  // The source decides, because the conversion can drop the setting that keeps a note private.
  const privateReasons: string[] = [];
  const check =
    rawMarkdown &&
    classifyFrontmatterCloudSafeStrict(rawMarkdown, run.cloudSafePolicy);
  if (check && !check.ok) {
    const isMalformed = check.reason === 'frontmatter-malformed';
    privateReasons.push(
      isMalformed
        ? 'source-frontmatter-malformed'
        : 'source-cloudsafe-preserved'
    );
  }

  const frontmatter: Record<string, StrictFrontmatterScalar> = {
    ...source.frontmatter,
    source: run.input.source,
    title,
  };
  if (sourceId) frontmatter.source_id = sourceId;
  if (tags.length > 0) frontmatter.tags ||= [...tags];
  if (created) frontmatter.created ||= created;
  if (updated) frontmatter.updated ||= updated;
  return {
    externalAssetUrls: new Set(source.externalAssetUrls),
    frontmatter,
    privateReasons,
    source,
    vaultPath: path,
  };
}

/** Files that are text, so that the scan for secrets can read them. */
const TEXT_ASSET = /\.(?:txt|csv|svg|pem|json|md|xml|env)$/i;

function stageAsset(
  { bytes, externalUrl, mimeType, sourcePath }: NormalizedSourceAsset,
  run: MigrationRun
): StagedAsset | null {
  const { maxAssetBytes } = run.limits;
  if (bytes && bytes.byteLength > maxAssetBytes) {
    run.ledger.push({
      category: 'asset',
      code: 'migration-asset-exceeds-limit',
      detail: `Skipped asset exceeding maxAssetBytes (${maxAssetBytes}).`,
      severity: 'warning',
      sourcePath,
    });
    return null;
  }
  const { path } = allocateUniqueVaultPath(
    sanitizeMigratedVaultPath(sourcePath, { prefixDir: 'assets' }),
    run.usedPaths
  );
  const matches =
    bytes && TEXT_ASSET.test(sourcePath)
      ? scanMigrationDlpMatches(
          UTF8_DECODER_LENIENT.decode(bytes),
          run.dlpDetectors
        )
      : [];
  if (matches.length > 0) {
    run.quarantine.push(
      toDlpFinding(matches, {
        action: 'auto-tagged-private',
        code: 'migration-asset-dlp-private',
        sourcePath,
        targetPath: path,
      })
    );
  }
  return {
    bytes,
    externalUrl,
    isPrivate: matches.length > 0,
    mimeType: mimeType ?? inferMimeTypeFromPath(path),
    referencedByDocs: new Set(),
    referencedByPrivateDocs: new Set(),
    sha256: sha256HexSync(bytes ?? externalUrl ?? sourcePath),
    sourcePath,
    vaultPath: path,
  };
}

/** Gives each note and each file its place in the vault, and remembers every name that a link can use for it. */
export function stageNormalizedWorkspace(run: MigrationRun): StagedWorkspace {
  const { input, ledger, limits } = run;
  const extraDocs = input.documents.length - limits.maxDocs;
  if (extraDocs > 0) {
    ledger.push({
      category: 'format',
      code: 'migration-max-docs-truncated',
      detail: `Truncated ${extraDocs} documents past maxDocs (${limits.maxDocs}).`,
      severity: 'loss',
      sourcePath: '(workspace)',
    });
  }

  const docs: StagedDoc[] = [];
  const docsById = new Map<string, StagedDoc>();
  const docsByName = new Map<string, StagedDoc[]>();
  for (const source of input.documents.slice(0, limits.maxDocs)) {
    const { aliases = [], sourceId, sourcePath, title } = source;
    const doc = stageDoc(source, run);
    docs.push(doc);
    if (sourceId) docsById.set(sourceId.toLowerCase(), doc);
    const names = [title, baseNameOf(sourcePath), sourcePath, ...aliases];
    for (const name of new Set(names.map(normalizeLookupKey))) {
      if (!name) continue;
      const same = docsByName.get(name) ?? [];
      docsByName.set(name, [...same, doc]);
    }
  }

  const assets: StagedAsset[] = [];
  const assetsByName = new Map<string, StagedAsset>();
  const assetsByPath = new Map<string, StagedAsset>();
  for (const source of (input.assets ?? []).slice(0, limits.maxAssets)) {
    const asset = stageAsset(source, run);
    if (!asset) continue;
    assets.push(asset);
    assetsByPath.set(asset.sourcePath.toLowerCase(), asset);
    assetsByPath.set(asset.vaultPath.toLowerCase(), asset);
    const name = baseNameOf(asset.sourcePath).toLowerCase();
    if (!assetsByName.has(name)) assetsByName.set(name, asset);
  }
  return { assets, assetsByName, assetsByPath, docs, docsById, docsByName };
}
