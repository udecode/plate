import { compareStrings } from '../values';
import { mapMarkdownProseOnly, sanitizeMarkdownXssAndLinks } from './markdown';
import { escapeWikilinkAlias, normalizeLookupKey } from './paths';
import type { StagedAsset, StagedDoc, StagedWorkspace } from './pipeline-stage';
import type {
  LossFidelityEntry,
  MigrationLinkRewrite,
  QuarantineFinding,
} from './types';

type LinkResolution =
  | Readonly<{ candidates: readonly string[]; kind: 'ambiguous' }>
  | Readonly<{ asset: StagedAsset; kind: 'asset' }>
  | Readonly<{ kind: 'broken' }>
  | Readonly<{ doc: StagedDoc; kind: 'doc' }>;

function resolveLinkTarget(
  rawTarget: string,
  workspace: StagedWorkspace
): LinkResolution {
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
    const byId = workspace.docBySourceId.get(compactId);
    if (byId) return { doc: byId, kind: 'doc' };
  }

  // Check Confluence page ID _12345.html
  const confIdMatch = /_(\d+)\.html?$/i.exec(decoded);
  if (confIdMatch) {
    const byId = workspace.docBySourceId.get(confIdMatch[1]);
    if (byId) return { doc: byId, kind: 'doc' };
  }

  // Check asset lookup
  const cleanAssetKey = decoded.replace(/^\.\//, '').toLowerCase();
  const assetMatch =
    workspace.assetBySourcePath.get(cleanAssetKey) ??
    workspace.assetByBaseName.get(
      cleanAssetKey.split('/').pop() ?? cleanAssetKey
    );
  if (assetMatch) return { asset: assetMatch, kind: 'asset' };

  // Strip heading / block anchor before doc lookup
  const baseTarget = decoded.split('#')[0] ?? decoded;
  const norm = normalizeLookupKey(baseTarget);
  const candidates = workspace.docByLookupKey.get(norm);
  if (candidates && candidates.length === 1) {
    return { doc: candidates[0], kind: 'doc' };
  }
  if (candidates && candidates.length > 1) {
    return {
      candidates: candidates.map((c) => c.vaultPath).sort(compareStrings),
      kind: 'ambiguous',
    };
  }
  return { kind: 'broken' };
}

export function sanitizeAndRewriteDocBody(params: {
  ambiguousLinks: Array<{
    candidates: readonly string[];
    fromDoc: string;
    target: string;
  }>;
  brokenLinks: Array<{ fromDoc: string; target: string }>;
  docAssets: Set<string>;
  docRewrittenLinks: MigrationLinkRewrite[];
  ledger: LossFidelityEntry[];
  quarantine: QuarantineFinding[];
  resolvedLinks: Array<{ fromDoc: string; target: string; toDoc: string }>;
  staged: StagedDoc;
  workspace: StagedWorkspace;
}): string {
  const {
    ambiguousLinks,
    brokenLinks,
    docAssets,
    docRewrittenLinks,
    ledger,
    quarantine,
    resolvedLinks,
    staged,
    workspace,
  } = params;

  const sanitized = sanitizeMarkdownXssAndLinks(
    staged.body,
    staged.sourcePath,
    quarantine,
    ledger,
    staged.externalAssetUrls
  );

  return mapMarkdownProseOnly(sanitized, (prose) => {
    // 1. Rewrite ![[embed]] and [[wikilink]]
    let next = prose.replaceAll(
      /(!?)\[\[([^\]\n]+)\]\]/g,
      (full, bang: string, inner: string) => {
        const pipeIdx = inner.indexOf('|');
        const rawTarget = (
          pipeIdx !== -1 ? inner.slice(0, pipeIdx) : inner
        ).trim();
        const rawAlias = pipeIdx !== -1 ? inner.slice(pipeIdx + 1).trim() : '';
        const hashIdx = rawTarget.indexOf('#');
        const pagePart =
          hashIdx !== -1 ? rawTarget.slice(0, hashIdx) : rawTarget;
        const anchorPart = hashIdx !== -1 ? rawTarget.slice(hashIdx) : '';

        const res = resolveLinkTarget(pagePart, workspace);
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

        const res = resolveLinkTarget(href, workspace);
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
}
