import { sha256HexSync } from '../../internal/edge-crypto';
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
  type StrictFrontmatterScalar,
  UTF8_DECODER_LENIENT,
  UTF8_ENCODER,
  compareBytewise,
} from './migrator-01';
import { canonicalJson, resolveMigrationLimits } from './migrator-02';
import {
  allocateUniqueVaultPath,
  applyCloudSafeFrontmatterTag,
  classifyFrontmatterCloudSafeStrict,
  emitStrictFrontmatter,
  sanitizeMigratedVaultPath,
} from './migrator-03';
import { exportMigratedVaultZip } from './migrator-04';
import {
  mapMarkdownProseOnly,
  sanitizeMarkdownXssAndLinks,
} from './migrator-05';
import {
  inferMimeTypeFromPath,
  redactDlpText,
  scanMigrationDlpMatches,
} from './migrator-06';
import { escapeWikilinkAlias, normalizeLookupKey } from './migrator-08';
import { materializeMigrationTables } from './migrator-09-tables';

/** Evaluates migrate normalized workspace in the workspace migrator and CloudSafe import engine. */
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

  // Step 1: Allocate collision-safe deterministic vault paths BEFORE link rewriting
  type StagedDoc = {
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

  // Step 2: Materialize Assets with collision-safe paths
  type StagedAsset = {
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

  const resolveLinkTarget = (
    rawTarget: string
  ):
    | Readonly<{ kind: 'ambiguous'; candidates: readonly string[] }>
    | Readonly<{ kind: 'asset'; asset: StagedAsset }>
    | Readonly<{ kind: 'broken' }>
    | Readonly<{ kind: 'doc'; doc: StagedDoc }> => {
    const decoded = (() => {
      try {
        return decodeURIComponent(rawTarget.trim());
      } catch {
        return rawTarget.trim();
      }
    })();

    // Check Notion 32-hex UUID in target or notion.so URL
    const uuidMatch =
      /([0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(
        decoded
      );
    if (uuidMatch) {
      const compactId = uuidMatch[1].replaceAll('-', '').toLowerCase();
      const byId = docBySourceId.get(compactId);
      if (byId) return { doc: byId, kind: 'doc' };
    }

    // Check Confluence page ID _12345.html
    const confIdMatch = /_(\d+)\.html?$/i.exec(decoded);
    if (confIdMatch) {
      const byId = docBySourceId.get(confIdMatch[1]);
      if (byId) return { doc: byId, kind: 'doc' };
    }

    // Check asset lookup
    const cleanAssetKey = decoded.replace(/^\.\//, '').toLowerCase();
    const assetMatch =
      assetBySourcePath.get(cleanAssetKey) ??
      assetByBaseName.get(cleanAssetKey.split('/').pop() ?? cleanAssetKey);
    if (assetMatch) return { asset: assetMatch, kind: 'asset' };

    // Strip heading / block anchor before doc lookup
    const baseTarget = decoded.split('#')[0] ?? decoded;
    const norm = normalizeLookupKey(baseTarget);
    const candidates = docByLookupKey.get(norm);
    if (candidates && candidates.length === 1) {
      return { doc: candidates[0], kind: 'doc' };
    }
    if (candidates && candidates.length > 1) {
      return {
        candidates: candidates.map((c) => c.vaultPath).sort(compareBytewise),
        kind: 'ambiguous',
      };
    }
    return { kind: 'broken' };
  };

  for (const staged of stagedDocs) {
    const docRewrittenLinks: MigrationLinkRewrite[] = [];
    const docAssets = new Set<string>();

    // Sanitize XSS / SSRF in prose (skipping code blocks)
    let body = sanitizeMarkdownXssAndLinks(
      staged.body,
      staged.sourcePath,
      quarantine,
      ledger,
      staged.externalAssetUrls
    );

    // Rewrite relative Markdown links [text](relative.md / .html / .docx) and ![[embeds]] / [[wikilinks]] in prose only
    body = mapMarkdownProseOnly(body, (prose) => {
      // 1. Rewrite ![[embed]] and [[wikilink]]
      let next = prose.replaceAll(
        /(!?)\[\[([^\]\n]+)\]\]/g,
        (full, bang: string, inner: string) => {
          const pipeIdx = inner.indexOf('|');
          const rawTarget = (
            pipeIdx !== -1 ? inner.slice(0, pipeIdx) : inner
          ).trim();
          const rawAlias =
            pipeIdx !== -1 ? inner.slice(pipeIdx + 1).trim() : '';
          const hashIdx = rawTarget.indexOf('#');
          const pagePart =
            hashIdx !== -1 ? rawTarget.slice(0, hashIdx) : rawTarget;
          const anchorPart = hashIdx !== -1 ? rawTarget.slice(hashIdx) : '';

          const res = resolveLinkTarget(pagePart);
          if (res.kind === 'asset') {
            docAssets.add(res.asset.vaultPath);
            const aliasSuffix = rawAlias ? `|${rawAlias}` : '';
            const rewritten = `${bang}[[${res.asset.vaultPath}${aliasSuffix}]]`;
            docRewrittenLinks.push({
              from: full,
              resolvedPath: res.asset.vaultPath,
              status: 'resolved',
              to: rewritten,
            });
            return rewritten;
          }
          if (res.kind === 'doc') {
            const targetSlug = res.doc.vaultPath.replace(/\.md$/i, '');
            const aliasSuffix = rawAlias
              ? `|${escapeWikilinkAlias(rawAlias)}`
              : '';
            const rewritten = `${bang}[[${targetSlug}${anchorPart}${aliasSuffix}]]`;
            resolvedLinks.push({
              fromDoc: staged.vaultPath,
              target: rawTarget,
              toDoc: res.doc.vaultPath,
            });
            docRewrittenLinks.push({
              from: full,
              resolvedPath: res.doc.vaultPath,
              status: 'resolved',
              to: rewritten,
            });
            return rewritten;
          }
          if (res.kind === 'ambiguous') {
            ambiguousLinks.push({
              candidates: res.candidates,
              fromDoc: staged.vaultPath,
              target: rawTarget,
            });
            docRewrittenLinks.push({
              from: full,
              status: 'ambiguous',
              to: full,
            });
            ledger.push({
              category: 'link',
              code: 'migration-ambiguous-wikilink',
              detail: `Ambiguous link "${rawTarget}" matched ${res.candidates.length} targets.`,
              severity: 'warning',
              sourcePath: staged.sourcePath,
              targetPath: staged.vaultPath,
            });
            return full;
          }
          brokenLinks.push({
            fromDoc: staged.vaultPath,
            target: rawTarget,
          });
          docRewrittenLinks.push({
            from: full,
            status: 'broken',
            to: full,
          });
          ledger.push({
            category: 'link',
            code: 'migration-broken-wikilink',
            detail: `Unresolved wikilink target "${rawTarget}".`,
            severity: 'loss',
            sourcePath: staged.sourcePath,
            targetPath: staged.vaultPath,
          });
          return full;
        }
      );

      // 2. Rewrite Markdown links [label](target) & images ![alt](target) pointing to local docs/assets or notion.so UUIDs
      next = next.replaceAll(
        /(!?)\[([^\]]*)\]\((<[^>]+>|[^)\s]+)\)/g,
        (full, bang: string, label: string, rawHref: string) => {
          const href =
            rawHref.startsWith('<') && rawHref.endsWith('>')
              ? rawHref.slice(1, -1)
              : rawHref;
          const isExternalHttp = /^https?:\/\//i.test(href);
          const isNotionUrl = /^https?:\/\/(?:www\.)?notion\.so\//i.test(href);
          if (isExternalHttp && !isNotionUrl) {
            return full;
          }
          if (href.startsWith('mailto:') || href.startsWith('#')) return full;

          const res = resolveLinkTarget(href);
          if (res.kind === 'asset') {
            docAssets.add(res.asset.vaultPath);
            const rewritten = `${bang}[[${res.asset.vaultPath}${label ? `|${escapeWikilinkAlias(label)}` : ''}]]`;
            docRewrittenLinks.push({
              from: full,
              resolvedPath: res.asset.vaultPath,
              status: 'resolved',
              to: rewritten,
            });
            return rewritten;
          }
          if (res.kind === 'doc') {
            const targetSlug = res.doc.vaultPath.replace(/\.md$/i, '');
            const alias =
              label.trim() &&
              label.trim().toLowerCase() !== res.doc.title.toLowerCase()
                ? `|${escapeWikilinkAlias(label)}`
                : '';
            const rewritten = `${bang}[[${targetSlug}${alias}]]`;
            resolvedLinks.push({
              fromDoc: staged.vaultPath,
              target: href,
              toDoc: res.doc.vaultPath,
            });
            docRewrittenLinks.push({
              from: full,
              resolvedPath: res.doc.vaultPath,
              status: 'resolved',
              to: rewritten,
            });
            return rewritten;
          }
          if (!isExternalHttp) {
            brokenLinks.push({ fromDoc: staged.vaultPath, target: href });
            docRewrittenLinks.push({ from: full, status: 'broken', to: full });
            ledger.push({
              category: 'link',
              code: 'migration-broken-relative-link',
              detail: `Unresolved relative link "${href}".`,
              severity: 'loss',
              sourcePath: staged.sourcePath,
              targetPath: staged.vaultPath,
            });
          }
          return full;
        }
      );

      return next;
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

      if (dlpAction === 'redact') {
        body = redactDlpText(body, scanMigrationDlpMatches(body, dlpDetectors));
        const reEmitted = emitStrictFrontmatter(staged.frontmatter, body, {
          cloudSafePolicy,
          namespaceImportedPolicyKeys: true,
        });
        finalMarkdown = reEmitted.markdown;
        finalFields = reEmitted.fields;
      } else if (dlpAction === 'block') {
        body = '> [!warning] Document quarantined due to DLP policy match.';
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
      const assetObj = assetBySourcePath.get(assetPath.toLowerCase());
      if (assetObj) {
        assetObj.referencedByDocs.add(staged.vaultPath);
        if (staged.isPrivate) {
          assetObj.referencedByPrivateDocs.add(staged.vaultPath);
          assetObj.cloudSafePrivate = true;
        }
      }
    }

    // Register any external URLs referenced by this doc as assets needing re-hosting (unless doc is private!)
    for (const extUrl of staged.externalAssetUrls) {
      const existing = assetBySourcePath.get(extUrl.toLowerCase());
      if (existing) {
        existing.referencedByDocs.add(staged.vaultPath);
        if (staged.isPrivate) {
          existing.referencedByPrivateDocs.add(staged.vaultPath);
          existing.cloudSafePrivate = true;
          existing.rehostRequired = false;
        }
      } else {
        const hash = sha256HexSync(extUrl).slice(0, 12);
        const extAsset: StagedAsset = {
          cloudSafePrivate: staged.isPrivate,
          externalUrl: extUrl,
          mimeType: inferMimeTypeFromPath(extUrl),
          referencedByDocs: new Set([staged.vaultPath]),
          referencedByPrivateDocs: staged.isPrivate
            ? new Set([staged.vaultPath])
            : new Set(),
          rehostRequired: !staged.isPrivate,
          sha256: sha256HexSync(extUrl),
          sizeBytes: 0,
          sourcePath: extUrl,
          vaultPath: `assets/external-${hash}.bin`,
        };
        stagedAssets.push(extAsset);
        assetBySourcePath.set(extUrl.toLowerCase(), extAsset);
      }
    }

    documents.push({
      assets: [...docAssets].sort(compareBytewise),
      body,
      cloudSafe: {
        private: staged.isPrivate,
        reasons: [...staged.cloudSafeReasons],
      },
      externalAssetUrls: [...staged.externalAssetUrls].sort(compareBytewise),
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

  // Append materialized row-note docs so .base views resolve real workspace docs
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
        // Re-scan AI output for DLP hits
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

  // Sort deterministically
  documents.sort((a, b) => compareBytewise(a.vaultPath, b.vaultPath));
  records.sort((a, b) => compareBytewise(a.basePath, b.basePath));

  const finalAssets: MigratedAsset[] = stagedAssets
    .map((a) => ({
      ...(a.bytes ? { bytes: a.bytes } : {}),
      cloudSafePrivate: a.cloudSafePrivate,
      ...(a.externalUrl ? { externalUrl: a.externalUrl } : {}),
      mimeType: a.mimeType,
      referencedByDocs: [...a.referencedByDocs].sort(compareBytewise),
      referencedByPrivateDocs: [...a.referencedByPrivateDocs].sort(
        compareBytewise
      ),
      rehostRequired: a.rehostRequired && !a.cloudSafePrivate,
      sha256: a.sha256,
      sizeBytes: a.sizeBytes,
      sourcePath: a.sourcePath,
      vaultPath: a.vaultPath,
    }))
    .sort((a, b) => compareBytewise(a.vaultPath, b.vaultPath));

  // Build artifact manifest (binds every emitted file's exact bytes & CloudSafe flag)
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
  manifest.sort((a, b) => compareBytewise(a.path, b.path));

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
    sha256HexSync(
      canonicalJson({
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
      })
    );
  const ledgerSha256 = sha256HexSync(canonicalJson({ ledger, quarantine }));
  const manifestSha256 = sha256HexSync(canonicalJson(manifest));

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
