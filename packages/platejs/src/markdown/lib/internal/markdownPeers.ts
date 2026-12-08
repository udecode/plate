import type remarkParseDefault from 'remark-parse';
import type remarkStringifyDefault from 'remark-stringify';
import type { unified as unifiedFn } from 'unified';

type MarkdownPeers = Readonly<{
  remarkParse: typeof remarkParseDefault;
  remarkStringify: typeof remarkStringifyDefault;
  unified: typeof unifiedFn;
}>;

type MarkdownPeerName = 'remark-parse' | 'remark-stringify' | 'unified';

const MARKDOWN_PEER_RANGES: Readonly<Record<MarkdownPeerName, string>> = {
  'remark-parse': '^11.0.0',
  'remark-stringify': '^11.0.0',
  unified: '^11.0.5',
};

const formatPeerList = (names: readonly MarkdownPeerName[]): string => {
  const quoted = names.map((name) => `"${name}"`);

  if (quoted.length === 1) return quoted[0];
  if (quoted.length === 2) return `${quoted[0]} and ${quoted[1]}`;

  return `${quoted.slice(0, -1).join(', ')}, and ${quoted.at(-1)}`;
};

const createMissingMarkdownPeersError = (
  missing: ReadonlyArray<Readonly<{ cause: unknown; name: MarkdownPeerName }>>
): Error => {
  const names = missing.map(({ name }) => name);
  const noun = names.length === 1 ? 'dependency' : 'dependencies';
  const installSpecs = names
    .map((name) => `${name}@${MARKDOWN_PEER_RANGES[name]}`)
    .join(' ');

  return new Error(
    `platejs/markdown requires the optional peer ${noun} ${formatPeerList(names)}. Install ${installSpecs} before using platejs/markdown.`,
    { cause: missing[0]?.cause }
  );
};

type MarkdownPeerLoadResult =
  | Readonly<{ error: Error; ok: false }>
  | Readonly<{ ok: true; peers: MarkdownPeers }>;

const resolveLoadedMarkdownPeers = (
  results: readonly [
    PromiseSettledResult<{ default: typeof remarkParseDefault }>,
    PromiseSettledResult<{ default: typeof remarkStringifyDefault }>,
    PromiseSettledResult<{ unified: typeof unifiedFn }>,
  ]
): MarkdownPeerLoadResult => {
  const [remarkParseResult, remarkStringifyResult, unifiedResult] = results;

  if (
    remarkParseResult.status === 'fulfilled' &&
    remarkStringifyResult.status === 'fulfilled' &&
    unifiedResult.status === 'fulfilled'
  ) {
    return {
      ok: true,
      peers: {
        remarkParse: remarkParseResult.value.default,
        remarkStringify: remarkStringifyResult.value.default,
        unified: unifiedResult.value.unified,
      },
    };
  }

  const missing: Array<Readonly<{ cause: unknown; name: MarkdownPeerName }>> =
    [];

  if (remarkParseResult.status === 'rejected') {
    missing.push({ cause: remarkParseResult.reason, name: 'remark-parse' });
  }
  if (remarkStringifyResult.status === 'rejected') {
    missing.push({
      cause: remarkStringifyResult.reason,
      name: 'remark-stringify',
    });
  }
  if (unifiedResult.status === 'rejected') {
    missing.push({ cause: unifiedResult.reason, name: 'unified' });
  }

  return {
    error: createMissingMarkdownPeersError(missing),
    ok: false,
  };
};

const loadedMarkdownPeers = resolveLoadedMarkdownPeers(
  await Promise.allSettled([
    import('remark-parse'),
    import('remark-stringify'),
    import('unified'),
  ])
);

export const getMarkdownPeers = (): MarkdownPeers => {
  if (!loadedMarkdownPeers.ok) {
    throw loadedMarkdownPeers.error;
  }

  return loadedMarkdownPeers.peers;
};
