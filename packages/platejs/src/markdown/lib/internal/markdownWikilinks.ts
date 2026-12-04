import type { Root } from 'mdast';
import type { Plugin as UnifiedPlugin } from 'unified';

import type { MdWikilink } from '../mdast';

// Minimal micromark protocol matching markdownTags.ts.
type Code = number | null;
type State = (code: Code) => State | undefined;
type Token = { type: string };
type Effects = {
  check: (construct: Construct, ok: State, nok: State) => State;
  consume: (code: Code) => void;
  enter: (type: string) => Token;
  exit: (type: string) => Token;
};
type Construct = {
  name?: string;
  partial?: boolean;
  tokenize: (effects: Effects, ok: State, nok: State) => State;
};

const TAB = 9;
const EXCLAMATION = 33;
const LPAREN = 40;
const LBRACKET = 91;
const BACKSLASH = 92;
const RBRACKET = 93;
const BACKTICK = 96;
const LF = 10;
const CR = 13;

const notFollowedByLinkTail: Construct = {
  partial: true,
  tokenize(effects, ok, nok) {
    const afterFirstBracket: State = (code) => {
      // `[[One]][[Two]]`: two `[` cannot be a CommonMark `[ref]` label tail.
      if (code === LBRACKET) return ok(code);

      return nok(code);
    };

    return (code) => {
      if (code === LPAREN) return nok(code);
      if (code === LBRACKET) {
        effects.consume(code);

        return afterFirstBracket;
      }

      return ok(code);
    };
  },
};

const parseWikilinkRawContent = (
  raw: string
):
  | Readonly<{
      alias?: string;
      blockId?: string;
      heading?: string;
      ok: true;
      target: string;
    }>
  | Readonly<{ ok: false }> => {
  if (raw.length === 0 || raw.includes('\0')) return { ok: false };

  // Split at the first alias pipe (`|` or GFM-table-escaped `\|`).
  let pipeIndex = -1;
  let pipeWidth = 1;

  for (let i = 0; i < raw.length; i += 1) {
    if (raw[i] === '\\' && raw[i + 1] === '|') {
      pipeIndex = i;
      pipeWidth = 2;
      break;
    }
    if (raw[i] === '|') {
      pipeIndex = i;
      pipeWidth = 1;
      break;
    }
  }

  const targetAndSubpath = pipeIndex === -1 ? raw : raw.slice(0, pipeIndex);
  const rawAlias =
    pipeIndex === -1 ? undefined : raw.slice(pipeIndex + pipeWidth);

  if (rawAlias !== undefined && rawAlias.trim().length === 0) {
    return { ok: false };
  }
  if (rawAlias !== undefined && rawAlias.includes('|')) {
    return { ok: false };
  }

  const hashIndex = targetAndSubpath.indexOf('#');
  const rawTarget =
    hashIndex === -1 ? targetAndSubpath : targetAndSubpath.slice(0, hashIndex);
  const rawSubpath =
    hashIndex === -1 ? undefined : targetAndSubpath.slice(hashIndex + 1);

  const target = rawTarget.trim();

  if (target.length === 0) return { ok: false };

  let blockId: string | undefined;
  let heading: string | undefined;

  if (rawSubpath !== undefined) {
    const trimmedSubpath = rawSubpath.trim();

    if (trimmedSubpath.length === 0) return { ok: false };
    if (trimmedSubpath.startsWith('^')) {
      const id = trimmedSubpath.slice(1).trim();

      if (id.length === 0) return { ok: false };
      blockId = id;
    } else {
      heading = trimmedSubpath;
    }
  }

  const alias = rawAlias !== undefined ? rawAlias.trim() : undefined;

  return {
    ...(alias !== undefined ? { alias } : {}),
    ...(blockId !== undefined ? { blockId } : {}),
    ...(heading !== undefined ? { heading } : {}),
    ok: true,
    target,
  };
};

const wikilinkConstruct: Construct = {
  name: 'wikilink',
  tokenize(effects, ok, nok) {
    let raw = '';
    let embed = false;

    const start: State = (code) => {
      if (code === EXCLAMATION) {
        embed = true;
        effects.enter('wikilink');
        effects.enter('wikilinkMarker');
        effects.consume(code);

        return afterBang;
      }
      if (code === LBRACKET) {
        effects.enter('wikilink');
        effects.enter('wikilinkMarker');
        effects.consume(code);

        return secondOpenBracket;
      }

      return nok(code);
    };

    const afterBang: State = (code) => {
      if (code === LBRACKET) {
        effects.consume(code);

        return secondOpenBracket;
      }

      return nok(code);
    };

    const secondOpenBracket: State = (code) => {
      if (code === LBRACKET) {
        effects.consume(code);
        effects.exit('wikilinkMarker');
        effects.enter('wikilinkBody');

        return insideBody;
      }

      return nok(code);
    };

    const insideBody: State = (code) => {
      if (
        code === null ||
        code < 0 ||
        code === TAB ||
        code === LF ||
        code === CR ||
        code === LBRACKET ||
        code === BACKTICK
      ) {
        return nok(code);
      }
      if (code === BACKSLASH) {
        effects.consume(code);
        raw += '\\';

        return afterBackslash;
      }
      if (code === RBRACKET) {
        effects.exit('wikilinkBody');
        effects.enter('wikilinkMarker');
        effects.consume(code);

        return secondCloseBracket;
      }
      effects.consume(code);
      raw += String.fromCodePoint(code);

      return insideBody;
    };

    const afterBackslash: State = (code) => {
      if (
        code === null ||
        code < 0 ||
        code === TAB ||
        code === LF ||
        code === CR ||
        code === LBRACKET ||
        code === RBRACKET ||
        code === BACKTICK
      ) {
        return nok(code);
      }
      effects.consume(code);
      raw += String.fromCodePoint(code);

      return insideBody;
    };

    const secondCloseBracket: State = (code) => {
      if (code !== RBRACKET) return nok(code);

      const parsed = parseWikilinkRawContent(raw);

      if (!parsed.ok) return nok(code);

      effects.consume(code);
      effects.exit('wikilinkMarker');
      effects.exit('wikilink');

      // Keep CommonMark nested-bracket syntax `[[label]](url)` and `![[alt]](url)` intact.
      return effects.check(notFollowedByLinkTail, ok, nok);
    };

    void embed;

    return start;
  },
};

type FromMarkdownCompileContext = {
  enter: (node: MdWikilink, token: unknown) => void;
  exit: (token: unknown) => void;
  sliceSerialize: (token: unknown) => string;
  stack: unknown[];
};

const isInsideImageAltStack = (stack: readonly unknown[]): boolean =>
  stack.some(
    (entry) =>
      entry !== null &&
      typeof entry === 'object' &&
      (entry as { type?: unknown }).type === 'image'
  );

const wikilinkFromMarkdown = {
  enter: {
    wikilink(this: FromMarkdownCompileContext, token: unknown) {
      const rawToken = this.sliceSerialize(token);

      if (isInsideImageAltStack(this.stack)) {
        // Inside `![see [[Note]]](url)`, emit literal text so `mdast-util-from-markdown`
        // keeps `[[Note]]` in `image.alt` instead of dropping non-text nodes.
        this.enter(
          { type: 'text', value: rawToken } as unknown as MdWikilink,
          token
        );

        return;
      }

      const embed = rawToken.startsWith('![[');
      const inner = rawToken.slice(embed ? 3 : 2, -2);
      const parsed = parseWikilinkRawContent(inner);

      const node: MdWikilink = {
        ...(parsed.ok && parsed.alias !== undefined
          ? { alias: parsed.alias }
          : {}),
        ...(parsed.ok && parsed.blockId !== undefined
          ? { blockId: parsed.blockId }
          : {}),
        ...(embed ? { embed: true } : {}),
        ...(parsed.ok && parsed.heading !== undefined
          ? { heading: parsed.heading }
          : {}),
        target: parsed.ok ? parsed.target : inner,
        type: 'wikilink',
      };

      this.enter(node, token);
    },
  },
  exit: {
    wikilink(this: FromMarkdownCompileContext, token: unknown) {
      this.exit(token);
    },
  },
};

const normalizeLinkIdentifier = (value: string): string =>
  value
    .trim()
    .replaceAll(/[ \t\r\n]+/g, ' ')
    .toLowerCase();

const formatRawWikilink = (node: MdWikilink): string => {
  const prefix = node.embed ? '![[' : '[[';
  const subpath =
    node.blockId !== undefined
      ? `#^${node.blockId}`
      : node.heading !== undefined
        ? `#${node.heading}`
        : '';
  const aliasPart = node.alias !== undefined ? `|${node.alias}` : '';

  return `${prefix}${node.target}${subpath}${aliasPart}]]`;
};

const collectDefinitionIdentifiers = (
  node: unknown,
  out: Set<string>
): void => {
  if (!node || typeof node !== 'object') return;
  const record = node as {
    children?: unknown[];
    identifier?: unknown;
    type?: unknown;
  };

  if (record.type === 'definition' && typeof record.identifier === 'string') {
    out.add(record.identifier.toLowerCase());
  }
  if (Array.isArray(record.children)) {
    for (const child of record.children) {
      collectDefinitionIdentifiers(child, out);
    }
  }
};

const reconcileWikilinksWithCommonMark = (
  node: unknown,
  definitions: ReadonlySet<string>,
  insideLink: boolean
): void => {
  if (!node || typeof node !== 'object') return;
  const record = node as { children?: unknown[]; type?: unknown };

  if (!Array.isArray(record.children)) return;

  const isLinkContainer =
    insideLink || record.type === 'link' || record.type === 'linkReference';
  const nextChildren: unknown[] = [];
  let changed = false;

  for (const child of record.children) {
    if (
      child &&
      typeof child === 'object' &&
      (child as { type?: unknown }).type === 'wikilink'
    ) {
      const wl = child as MdWikilink;

      if (isLinkContainer) {
        // CommonMark forbids nested links; keep `[see [[Note]]](url)` literal text intact.
        nextChildren.push({
          ...(wl.position ? { position: wl.position } : {}),
          type: 'text',
          value: formatRawWikilink(wl),
        });
        changed = true;
        continue;
      }

      if (
        !wl.embed &&
        wl.alias === undefined &&
        wl.blockId === undefined &&
        wl.heading === undefined
      ) {
        const normalizedId = normalizeLinkIdentifier(wl.target);

        if (definitions.has(normalizedId)) {
          // CommonMark shortcut reference link `[x]: url` inside `[[x]]` takes precedence.
          nextChildren.push(
            { type: 'text', value: '[' },
            {
              children: [{ type: 'text', value: wl.target }],
              identifier: normalizedId,
              label: wl.target,
              referenceType: 'shortcut',
              type: 'linkReference',
            },
            { type: 'text', value: ']' }
          );
          changed = true;
          continue;
        }
      }
    }

    reconcileWikilinksWithCommonMark(child, definitions, isLinkContainer);
    nextChildren.push(child);
  }

  if (changed) {
    record.children = nextChildren;
  }
};

/**
 * Selective micromark + mdast parser extension for native Obsidian/Reflect
 * `[[wikilink]]` and `![[embed]]` syntax. Activated only when an installed
 * plugin (such as `BaseReferencePlugin`) registers a `wikilink` decoder.
 */
export const remarkMarkdownWikilinks: UnifiedPlugin<[], Root> = function () {
  const data = this.data() as {
    fromMarkdownExtensions?: unknown[];
    micromarkExtensions?: unknown[];
  };

  (data.micromarkExtensions ??= []).push({
    text: {
      [EXCLAMATION]: wikilinkConstruct,
      [LBRACKET]: wikilinkConstruct,
    },
  });
  (data.fromMarkdownExtensions ??= []).push(wikilinkFromMarkdown);

  return (tree: Root) => {
    const definitions = new Set<string>();

    collectDefinitionIdentifiers(tree, definitions);
    reconcileWikilinksWithCommonMark(tree, definitions, false);
  };
};

/**
 * Selective `mdast-util-to-markdown` writer extension for `MdWikilink` nodes
 * plus phrasing escape for literal `[[` when wikilink parsing is enabled.
 */
export const remarkMarkdownWikilinkWriter: UnifiedPlugin<[], Root> =
  function () {
    const data = this.data() as {
      toMarkdownExtensions?: unknown[];
    };

    (data.toMarkdownExtensions ??= []).push({
      handlers: {
        wikilink(
          node: MdWikilink,
          _parent: unknown,
          state: Readonly<{ stack?: readonly string[] }>
        ): string {
          const inTableCell = state.stack?.includes('tableCell') ?? false;
          const prefix = node.embed ? '![[' : '[[';
          const subpath =
            node.blockId !== undefined
              ? `#^${node.blockId}`
              : node.heading !== undefined
                ? `#${node.heading}`
                : '';
          const pipe = inTableCell ? '\\|' : '|';
          const aliasPart =
            node.alias !== undefined ? `${pipe}${node.alias}` : '';

          return `${prefix}${node.target}${subpath}${aliasPart}]]`;
        },
      },
      unsafe: [
        {
          after: '\\[',
          character: '[',
          inConstruct: 'phrasing',
        },
      ],
    });
  };
