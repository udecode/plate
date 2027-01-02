import { compareStrings } from '../../internal/engine-kit';
import {
  mapMarkdownProseOnly,
  sanitizeMarkdownXssAndLinks,
  unwrapTarget,
} from './markdown';
import { baseNameOf, escapeWikilinkAlias, normalizeLookupKey } from './paths';
import type { StagedAsset, StagedDoc, StagedWorkspace } from './pipeline-stage';
import type {
  LossFidelityEntry,
  MigrationLinkGraph,
  MigrationLinkRewrite,
  MigrationLog,
} from './types';

/** Every link that was found so far. */
export type LinkGraphDraft = {
  [Kind in keyof MigrationLinkGraph]: Array<MigrationLinkGraph[Kind][number]>;
};

const UUID =
  /[\da-f]{32}|[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}/i;

/** Finds what a link points to. Ids win over names, because Notion and Confluence keep them when a title changes. */
function findTarget(
  target: string,
  workspace: StagedWorkspace
): Readonly<{ asset?: StagedAsset; docs: readonly StagedDoc[] }> {
  const { assetsByName, assetsByPath, docsById, docsByName } = workspace;
  let path = target.trim();
  try {
    path = decodeURIComponent(path);
  } catch {
    // A name with a percent sign in it is no escape.
  }
  const notionId = UUID.exec(path)?.[0].replaceAll('-', '').toLowerCase();
  const pageId = /_(\d+)\.html?$/i.exec(path)?.[1];
  const byId = docsById.get(notionId ?? '') ?? docsById.get(pageId ?? '');
  if (byId) return { docs: [byId] };
  const file = path.replace(/^\.\//, '').toLowerCase();
  const asset = assetsByPath.get(file) ?? assetsByName.get(baseNameOf(file));
  if (asset) return { asset, docs: [] };
  return { docs: docsByName.get(normalizeLookupKey(path.split('#')[0])) ?? [] };
}

type NoteLink = Readonly<{
  alias: (doc?: StagedDoc) => string;
  anchor?: string;
  bang: string;
  /** What the link is called when it has no target. Without it, such a link is fine as it is. */
  brokenAs?: 'relative-link' | 'wikilink';
  from: string;
  page: string;
  target: string;
}>;

/** Takes unsafe content out of a note, and points its links at the new places. */
export function rewriteDocBody(
  { externalAssetUrls, source, vaultPath }: StagedDoc,
  workspace: StagedWorkspace,
  graph: LinkGraphDraft,
  log: MigrationLog
): Readonly<{
  assets: readonly StagedAsset[];
  body: string;
  rewrittenLinks: readonly MigrationLinkRewrite[];
}> {
  const { sourcePath } = source;
  const assets = new Set<StagedAsset>();
  const rewrittenLinks: MigrationLinkRewrite[] = [];
  /** Keeps a link that has no single target, and says why. */
  const keep = (
    from: string,
    status: 'ambiguous' | 'broken',
    entry: Pick<LossFidelityEntry, 'code' | 'detail' | 'severity'>
  ) => {
    rewrittenLinks.push({ from, status, to: from });
    log.ledger.push({
      ...entry,
      category: 'link',
      sourcePath,
      targetPath: vaultPath,
    });
    return from;
  };
  const rewrite = (link: NoteLink): string => {
    const { anchor = '', bang, brokenAs, from, target } = link;
    const { asset, docs } = findTarget(link.page, workspace);
    if (docs.length > 1) {
      const candidates = docs.map((doc) => doc.vaultPath).sort(compareStrings);
      graph.ambiguous.push({ candidates, fromDoc: vaultPath, target });
      return keep(from, 'ambiguous', {
        code: 'migration-ambiguous-wikilink',
        detail: `Ambiguous link "${target}" matched ${docs.length} targets.`,
        severity: 'warning',
      });
    }
    const [doc] = docs;
    const resolvedPath = asset?.vaultPath ?? doc?.vaultPath;
    if (!resolvedPath) {
      if (!brokenAs) return from;
      const what =
        brokenAs === 'wikilink' ? 'wikilink target' : 'relative link';
      graph.broken.push({ fromDoc: vaultPath, target });
      return keep(from, 'broken', {
        code: `migration-broken-${brokenAs}`,
        detail: `Unresolved ${what} "${target}".`,
        severity: 'loss',
      });
    }
    let place = resolvedPath;
    if (asset) assets.add(asset);
    else {
      place = `${resolvedPath.replace(/\.md$/i, '')}${anchor}`;
      graph.resolved.push({ fromDoc: vaultPath, target, toDoc: resolvedPath });
    }
    const alias = link.alias(doc);
    const to = `${bang}[[${place}${alias ? `|${alias}` : ''}]]`;
    rewrittenLinks.push({ from, resolvedPath, status: 'resolved', to });
    return to;
  };

  const safe = sanitizeMarkdownXssAndLinks(
    source.body,
    sourcePath,
    log,
    externalAssetUrls
  );
  const body = mapMarkdownProseOnly(safe, (prose) =>
    prose
      .replaceAll(
        /(!?)\[\[([^\]\n|]+)(?:\|([^\]\n]*))?\]\]/g,
        (from, bang: string, rawTarget: string, rawAlias = '') => {
          const target = rawTarget.trim();
          const [page] = target.split('#', 1);
          const name = rawAlias.trim();
          return rewrite({
            // The alias of an image can be its size, as in `alt|300`.
            alias: (doc) => (doc ? escapeWikilinkAlias(name) : name),
            anchor: target.slice(page.length),
            bang,
            brokenAs: 'wikilink',
            from,
            page,
            target,
          });
        }
      )
      .replaceAll(
        /(!?)\[([^\]]*)\]\((<[^>]+>|[^)\s]+)\)/g,
        (from, bang: string, label: string, rawTarget: string) => {
          const target = unwrapTarget(rawTarget);
          const isNotion = /^https?:\/\/(?:www\.)?notion\.so\//i.test(target);
          if (!isNotion && /^(?:https?:\/\/|mailto:|#)/i.test(target)) {
            return from;
          }
          const name = escapeWikilinkAlias(label);
          return rewrite({
            alias: (doc) =>
              label.trim().toLowerCase() === doc?.source.title.toLowerCase()
                ? ''
                : name,
            bang,
            brokenAs: isNotion ? undefined : 'relative-link',
            from,
            page: target,
            target,
          });
        }
      )
  );
  return { assets: [...assets], body, rewrittenLinks };
}
