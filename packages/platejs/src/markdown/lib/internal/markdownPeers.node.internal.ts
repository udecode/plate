import { createRequire } from 'node:module';

import type remarkParseDefault from 'remark-parse';
import type remarkStringifyDefault from 'remark-stringify';
import type { unified as unifiedFn } from 'unified';

import type { MarkdownPeers } from './markdownPeers.static.internal';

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

const isMissingModuleError = (error: unknown): boolean => {
  if (!error || typeof error !== 'object') return false;
  const { code } = error as { code?: unknown };

  return code === 'MODULE_NOT_FOUND' || code === 'ERR_MODULE_NOT_FOUND';
};

type MarkdownPeerLoadResult =
  | Readonly<{ error: Error; ok: false }>
  | Readonly<{ ok: true; peers: MarkdownPeers }>;

const require = createRequire(import.meta.url);

const loadPeer = <T>(
  name: MarkdownPeerName,
  load: () => T,
  missing: Array<Readonly<{ cause: unknown; name: MarkdownPeerName }>>
): T | undefined => {
  try {
    return load();
  } catch (error) {
    if (!isMissingModuleError(error)) throw error;
    missing.push({ cause: error, name });

    return undefined;
  }
};

const loadMarkdownPeers = (): MarkdownPeerLoadResult => {
  const missing: Array<Readonly<{ cause: unknown; name: MarkdownPeerName }>> =
    [];
  const remarkParseMod = loadPeer(
    'remark-parse',
    () => require('remark-parse') as { default: typeof remarkParseDefault },
    missing
  );
  const remarkStringifyMod = loadPeer(
    'remark-stringify',
    () =>
      require('remark-stringify') as {
        default: typeof remarkStringifyDefault;
      },
    missing
  );
  const unifiedMod = loadPeer(
    'unified',
    () => require('unified') as { unified: typeof unifiedFn },
    missing
  );

  if (
    missing.length > 0 ||
    !remarkParseMod ||
    !remarkStringifyMod ||
    !unifiedMod
  ) {
    return {
      error: createMissingMarkdownPeersError(missing),
      ok: false,
    };
  }

  return {
    ok: true,
    peers: {
      remarkParse: remarkParseMod.default,
      remarkStringify: remarkStringifyMod.default,
      unified: unifiedMod.unified,
    },
  };
};

let loadedMarkdownPeers: MarkdownPeerLoadResult | null = null;

export const getMarkdownPeers = (): MarkdownPeers => {
  loadedMarkdownPeers ??= loadMarkdownPeers();

  if (!loadedMarkdownPeers.ok) {
    throw loadedMarkdownPeers.error;
  }

  return loadedMarkdownPeers.peers;
};
