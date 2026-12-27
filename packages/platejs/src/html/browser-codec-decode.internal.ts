import { getHtmlDocument } from '#html-platform-source';

import {
  AuthoredPolicyPort,
  type CompiledPlugins,
  type Descendant,
  type Editor,
  type ElementNode,
  isElementNode,
  pluginOptions,
} from '../core';
import {
  assertOptionsObject,
  partitionErrorFirstDiagnostics,
  resolveLossPolicy,
  resolveTextParseLimits,
} from '../interchange/conversion-laws';
import { decodeElNode } from './browser-codec-decode-el.internal';
import { decodeInlineNodes } from './browser-codec-decode-inline.internal';
import {
  createDecodePropHelpers,
  type DecodeBaseEnv,
  type DecodeHelpers,
  type DState,
} from './browser-codec-decode-props.internal';
import { resolveCodecs } from './browser-codec-registry.internal';
import {
  A,
  BUILTIN_KEYS,
  emptyP,
  ga,
  isEl,
  isTxt,
  isWs,
  tagOf,
} from './browser-codec-shared.internal';
import { restoreAppleConvertedSpaces } from './html-dom.internal';
import { parseHtmlToRoot as parseBrowserHtmlToRoot } from './htmlBrowserBackend.internal';
import type { ParseHtmlToRoot } from './htmlParserBackend.types.internal';
import {
  htmlTreeLocation,
  type HtmlUnsafeRemoval,
  sanitizeHtmlDom,
  unsafeContentDiagnostic,
} from './htmlSafety';
import {
  getListMarkerReader,
  indentTargetTypes,
  num,
  resolveIndentOptions,
} from './list-shared';
import { prepareNotionClipboardHtml } from './notionClipboard.internal';
import type {
  HtmlDiagnostic,
  HtmlErrorDiagnostic,
  HtmlParseOptions,
  HtmlWarningDiagnostic,
} from './types';

export type ParseHtmlResult =
  | Readonly<{
      diagnostics: readonly [HtmlErrorDiagnostic, ...HtmlDiagnostic[]];
      ok: false;
    }>
  | Readonly<{
      diagnostics: readonly HtmlWarningDiagnostic[];
      inlineOnly: boolean;
      nodes: Descendant[];
      ok: true;
      roots?: Readonly<Record<string, readonly Descendant[]>>;
      skippedPlainTextMatch?: boolean;
    }>;

export function parseHtmlInternal(
  source: string,
  kind: 'document' | 'slice',
  options?: HtmlParseOptions & {
    readonly compiledPlugins?: CompiledPlugins;
    readonly editor?: Editor;
    readonly includeParserRecovery?: boolean;
    readonly parseHtmlToRoot?: ParseHtmlToRoot;
    readonly skipMaxBytes?: boolean;
    readonly transferSnapshot?: {
      readonly files?: unknown;
      readonly getData: (t: string) => string;
      readonly types: readonly string[];
    };
  }
): ParseHtmlResult {
  assertOptionsObject('HTML parse', options, true);
  const policy = resolveLossPolicy(options?.lossPolicy);
  const limits = resolveTextParseLimits('HTML', options?.limits);
  const codecs = resolveCodecs(options);
  const known = codecs && codecs.hasDecodePlugins ? codecs.known : BUILTIN_KEYS;
  const snap = options?.transferSnapshot;
  const isClip = Boolean(snap);
  const admitsMathml = codecs?.admitsMathml ?? false;
  const allowUploadBlobs = Boolean(
    codecs?.known.has('upload') &&
    options?.editor?.getPort(AuthoredPolicyPort)?.getView().intent !== 'propose'
  );
  const bareTable =
    kind === 'document' &&
    /^\s*<(?:tr|td|th|thead|tbody|tfoot)\b/i.test(source);
  const parseSrc = bareTable ? `<table>${source}</table>` : source;
  const skipPlain =
    snap && snap.getData('text/html') === source
      ? snap.getData('text/plain') || undefined
      : undefined;
  const fullDocument =
    kind === 'slice' &&
    /^\s*(?:<!doctype\s+html[^>]*>\s*)?<html\b/i.test(source);
  const runParseHtmlToRoot = options?.parseHtmlToRoot ?? parseBrowserHtmlToRoot;
  const parsed = runParseHtmlToRoot(
    parseSrc,
    fullDocument ? 'document' : kind,
    () => {
      const host = getHtmlDocument();
      return host
        ? (host.implementation?.createHTMLDocument?.('') ?? host)
        : undefined;
    },
    {
      admitsMathml,
      allowUploadBlobs,
      limits,
      skipMaxBytes: options?.skipMaxBytes,
      skipWhenPlainTextEquals: skipPlain,
    }
  );
  if (!parsed.ok) {
    return { diagnostics: parsed.diagnostics, ok: false };
  }
  if (parsed.skippedPlainTextMatch) {
    return {
      diagnostics: [],
      inlineOnly: false,
      nodes: [],
      ok: true,
      skippedPlainTextMatch: true,
    };
  }
  const diagnostics: HtmlDiagnostic[] = [];
  for (const d of parsed.diagnostics) {
    if (d.code === 'html-parser-recovery' && !options?.includeParserRecovery) {
      continue;
    }
    if (
      policy === 'reject' &&
      d.code === 'html-unsafe-content' &&
      d.impact === 'lossy' &&
      d.action === 'removed'
    ) {
      diagnostics.push({ ...d, severity: 'error' });
    } else {
      diagnostics.push(d);
    }
  }
  const { root } = parsed;
  const doc = root.ownerDocument;
  const repSan = (base: Element) => (el: Element, r: HtmlUnsafeRemoval) =>
    diagnostics.push(
      unsafeContentDiagnostic(r, { source: htmlTreeLocation(base, el) }, policy)
    );
  if (kind === 'slice') restoreAppleConvertedSpaces(root, source);
  if (snap) prepareNotionClipboardHtml(root, snap);
  if (codecs && doc) {
    let prepped = false;
    const seenPrep = new Set<unknown>();
    for (const c of codecs.all) {
      const fn = c.prepareDocument;
      if (!fn) continue;
      const key = String(fn);
      if (seenPrep.has(fn) || seenPrep.has(key)) continue;
      seenPrep.add(fn);
      seenPrep.add(key);
      prepped = true;
      try {
        fn({ document: doc });
      } catch {
        /* ignore */
      }
    }
    if (prepped) {
      sanitizeHtmlDom(root, repSan(root), { admitsMathml, allowUploadBlobs });
    }
  }

  let seq = 0;
  const ed = options?.editor;
  const hasList = known.has('list');
  const hasInd = known.has('indent');
  const indOpts = ed ? (pluginOptions(ed, 'indent') ?? {}) : {};
  const listOpts = ed ? (pluginOptions(ed, 'list') ?? {}) : {};
  const contTargets = new Set(
    indentTargetTypes(indOpts.targetPlugins ? indOpts : listOpts)
  );
  const listTargets = new Set(indentTargetTypes(listOpts));
  if (!Array.isArray(listOpts.targetPlugins)) listTargets.add('image');
  const { indentMax, offset, unit } = resolveIndentOptions(indOpts);
  const resolveMarker = ed ? getListMarkerReader(ed) : undefined;
  const remapped = new Map<string, string>();
  const nextSeq = () => {
    seq += 1;
    return seq;
  };
  const nextId = () => `list_${nextSeq()}`;
  const resId = (raw: string | null | undefined, fb: string) => {
    if (!raw) return fb;
    let id = remapped.get(raw);
    if (!id) {
      id = nextId();
      remapped.set(raw, id);
    }
    return id;
  };

  const env: DecodeBaseEnv = {
    codecs,
    contTargets,
    diagnostics,
    docs: /docs-internal-guid/i.test(source),
    droppedEl: false,
    hasInd,
    hasList,
    indentMax,
    isClip,
    kind,
    known,
    listTargets,
    nextId,
    nextSeq,
    offset,
    policy,
    resId,
    roots: {},
    sawBlock: false,
    source,
    unit,
  };

  const propHelpers = createDecodePropHelpers(env);
  const { isInlineDom, isOnlyBrOrWs, matchEl, hasBlockDesc, splitBlocks } =
    propHelpers;
  const S0: DState = {
    inCode: false,
    inhM: {},
    inhW: 400,
    ld: 1,
    shaded: false,
    wsPre:
      options?.collapseWhitespace === false ||
      (kind === 'document' && propHelpers.nextWsPre(root, false)),
  };

  const isWsOnly = (n: Node): boolean =>
    isWs(n) ||
    (isEl(n) &&
      tagOf(n) === 'span' &&
      !matchEl(n, 'span') &&
      Array.from(n.childNodes).every(isWsOnly));

  const decodeBlocks = (parent: Element, st: DState): Descendant[] => {
    const out: Descendant[] = [];
    let pending: Node[] = [];
    let skipStrayP = false;
    const flush = () => {
      if (!pending.length) return;
      if (!st.wsPre && isOnlyBrOrWs(pending)) {
        for (const n of pending) {
          if (isEl(n) && ga(n, 'class') !== 'Apple-interchange-newline') {
            env.sawBlock = true;
            out.push(emptyP());
          }
        }
      } else if (
        !(
          hasList &&
          options?.collapseWhitespace !== false &&
          pending.every(isWsOnly)
        ) &&
        pending.some(
          (n) =>
            isEl(n) ||
            (st.wsPre
              ? (n.nodeValue ?? '').length > 0
              : (n.nodeValue ?? '').trim())
        )
      ) {
        out.push(...splitBlocks(decodeInline(pending, st), 'paragraph'));
      }
      pending = [];
    };
    for (let cur = parent.firstChild; cur; cur = cur.nextSibling) {
      if (isTxt(cur)) {
        if (
          (st.wsPre
            ? (cur.nodeValue ?? '').length > 0
            : (cur.nodeValue ?? '').trim()) ||
          pending.length
        ) {
          pending.push(cur);
        }
        continue;
      }
      if (
        !isEl(cur) ||
        cur.hasAttribute('data-editor-prevent-deserialization') ||
        cur.hasAttribute('data-editor-spacer')
      ) {
        continue;
      }
      const tag = tagOf(cur);
      if (
        hasList &&
        tag === 'p' &&
        !cur.firstChild &&
        (cur.hasAttribute('data-editor-node') ||
          cur.hasAttribute('data-indent'))
      ) {
        const nx = cur.nextElementSibling;
        if (
          nx &&
          (tagOf(nx) === 'ol' || tagOf(nx) === 'ul') &&
          nx.hasAttribute(`${A}list-id`)
        ) {
          flush();
          skipStrayP = true;
          continue;
        }
      }
      if (skipStrayP && tag !== 'ol' && tag !== 'ul') {
        skipStrayP = false;
        if (tag === 'p' && !cur.firstChild && !cur.attributes.length) {
          continue;
        }
      }
      const m = matchEl(cur, tag);
      if (
        (m ? m.isInline : isInlineDom(cur)) &&
        (tag !== 'img' || pending.length > 0) &&
        !hasBlockDesc(cur)
      ) {
        pending.push(cur);
        continue;
      }
      flush();
      const items = decodeEl(cur, st);
      const f = tag === 'ol' && hasList ? items[0] : undefined;
      if (
        f &&
        isElementNode(f) &&
        f.listType === 'numbered' &&
        f.listStart &&
        ga(cur, 'start') &&
        !ga(cur, `${A}list-id`)
      ) {
        const prev = out.findLast(
          (n): n is ElementNode =>
            isElementNode(n) &&
            n.listType === 'numbered' &&
            n.indent === f.indent
        );
        if (
          prev &&
          resolveMarker?.(out, prev)?.ordinal === num(f.listStart) - 1
        ) {
          const id = f.listId;
          items.forEach((it, idx) => {
            if (!isElementNode(it) || it.listId !== id) return;
            const { listStart: _drop, ...rest } = it;
            items[idx] = {
              ...(idx === 0 ? rest : it),
              children: it.children,
              listId: prev.listId,
              type: it.type,
            };
          });
        }
      }
      out.push(...items);
    }
    flush();
    return out;
  };

  const decodeInline = (
    parent: Node | readonly Node[],
    st: DState,
    heading = 0
  ): Descendant[] => decodeInlineNodes(helpers, parent, st, heading);

  const decodeEl = (cur: Element, st: DState): Descendant[] =>
    decodeElNode(helpers, cur, st);

  const helpers: DecodeHelpers = Object.assign(env, propHelpers, {
    decodeBlocks,
    decodeEl,
    decodeInline,
    S0,
  });

  const rawNodes = decodeBlocks(root, S0);
  const inlineOnly =
    !env.sawBlock &&
    rawNodes.length === 1 &&
    isElementNode(rawNodes[0]) &&
    rawNodes[0].type === 'paragraph';
  const part = partitionErrorFirstDiagnostics(diagnostics);
  return part
    ? { diagnostics: part, ok: false }
    : {
        diagnostics: diagnostics.filter(
          (d): d is HtmlWarningDiagnostic => d.severity === 'warning'
        ),
        inlineOnly,
        nodes:
          rawNodes.length || env.droppedEl || kind === 'slice'
            ? rawNodes
            : [emptyP()],
        ok: true,
        ...(Object.keys(env.roots).length && { roots: env.roots }),
      };
}
