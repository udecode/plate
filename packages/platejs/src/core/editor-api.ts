import {
  cloneValue,
  getNodeAt,
  isSafeObjectKey,
  pathCompare,
  pathStartsWith,
} from './clone';
import { type EditorSurfaceRuntime, EMPTY_CHILDREN } from './commit-pipeline';
import {
  getEditorHistoryCoordinator,
  reconfigureEditorPlugins,
} from './editor';
import {
  evaluateTransferPlan,
  getOrderedSelectionEndpointsFromView,
} from './editor-read';
import type {
  Editor,
  EditorApi,
  EditorRead,
  EditorUpdateHelper,
  EditorUpdateResult,
  RootScope,
  RootTransaction,
} from './editor-types';
import { renderNodeToHtml, sanitizeUrl } from './html';
import { compileHtmlToNodes, type HtmlCodecDescriptor } from './html-parse';
import { DOMHostPort, HtmlCodecPort } from './ports';
import { extractSlice } from './schema';
import type { Transaction } from './transaction';
import { isPointLike, isRangeLike } from './tx-delete';
import type {
  Commit,
  CommitMeta,
  Descendant,
  DocumentValue,
  ElementNode,
  HistoryEffectRegistration,
  HistoryRecordResult,
  HistoryResult,
  Path,
  Point,
  Selection,
} from './types';
import { isElementNode, isTextNode } from './types';

// oxlint-disable-next-line plate/no-branded-value -- legacy clipboard MIME wire format compatibility; expires 2027-03-15; approved zbeyens
const CLIPBOARD_SLICE_MIME = 'application/x-plate-slice';
// oxlint-disable-next-line plate/no-branded-value -- legacy clipboard MIME wire format compatibility; expires 2027-03-15; approved zbeyens
const CLIPBOARD_FRAGMENT_MIME = 'application/x-plate-fragment';
// oxlint-disable-next-line plate/no-branded-value -- legacy clipboard HTML attribute wire format compatibility; expires 2027-03-15; approved zbeyens
const CLIPBOARD_SLICE_ATTR = 'data-plate-slice';

const toMetaTags = (tags?: string | readonly string[]): readonly string[] =>
  tags === undefined ? [] : typeof tags === 'string' ? [tags] : tags;

const escapeBasicHtml = (raw: string): string =>
  raw.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

const escapeHtmlAttr = (raw: string): string =>
  raw
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');

const SAFE_SERIALIZE_TAG_RE = /^[a-z][a-z0-9-]*$/i;
const SAFE_ATTR_KEY_RE = /^[a-zA-Z_][a-zA-Z0-9_:-]*$/;
const VOID_SERIALIZE_TAGS = new Set(['br', 'col', 'hr', 'img', 'wbr']);
const STANDARD_MARK_TAGS: ReadonlyArray<readonly [string, string]> = [
  ['bold', 'strong'],
  ['italic', 'em'],
  ['underline', 'u'],
  ['strikethrough', 's'],
  ['code', 'code'],
  ['subscript', 'sub'],
  ['superscript', 'sup'],
  ['highlight', 'mark'],
];

const formatEncodedAttrs = (encoded: Record<string, unknown>): string => {
  let out = '';
  const attrs = encoded.attributes ?? encoded.attrs;
  if (attrs && typeof attrs === 'object' && !Array.isArray(attrs)) {
    for (const [k, v] of Object.entries(attrs as Record<string, unknown>)) {
      if (
        v === undefined ||
        v === null ||
        v === false ||
        !SAFE_ATTR_KEY_RE.test(k)
      ) {
        continue;
      }
      const strVal =
        v === true
          ? ''
          : typeof v === 'string' ||
              typeof v === 'number' ||
              typeof v === 'bigint'
            ? String(v)
            : '';
      out += ` ${k}="${escapeHtmlAttr(strVal)}"`;
    }
  }
  if (typeof encoded.className === 'string' && encoded.className.length > 0) {
    out += ` class="${escapeHtmlAttr(encoded.className)}"`;
  }
  if (
    encoded.style &&
    typeof encoded.style === 'object' &&
    !Array.isArray(encoded.style)
  ) {
    const parts: string[] = [];
    for (const [k, v] of Object.entries(
      encoded.style as Record<string, unknown>
    )) {
      if (typeof v !== 'string' && typeof v !== 'number') continue;
      const cssProp = k
        .replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)
        .toLowerCase();
      parts.push(`${cssProp}: ${String(v)}`);
    }
    if (parts.length > 0) {
      out += ` style="${escapeHtmlAttr(parts.join('; '))}"`;
    }
  }
  return out;
};

interface PluginTransferFormatSpec {
  readonly accept?: (ctx: Record<string, unknown>) => boolean;
  readonly decode?: (ctx: Record<string, unknown>) => unknown;
  readonly mimeType?: string;
  readonly priority?: number;
}

/**
 * Decodes a clipboard/drag DataTransfer payload using installed plugin `dataTransferFormats`
 * (including dependencies), ordered by descending priority and safely continuing on null/throw.
 */
export function decodePluginTransferFormats(
  editor: Editor,
  dataTransfer?: {
    readonly files?: unknown;
    readonly getData?: (type: string) => string;
    readonly types?: readonly string[] | Iterable<string>;
  },
  onError?: (error: unknown) => void
): unknown {
  if (!dataTransfer?.getData) return null;

  const collected: Array<{
    readonly fmt: PluginTransferFormatSpec;
    readonly order: number;
    readonly ownerHandle: unknown;
    readonly priority: number;
  }> = [];
  const seenFormats = new Set<object>();
  const seenDeps = new Set<object>();
  let order = 0;

  const addFormatList = (raw: unknown, ownerHandle: unknown) => {
    if (!Array.isArray(raw)) return;
    for (const item of raw) {
      if (
        !item ||
        typeof item !== 'object' ||
        seenFormats.has(item) ||
        typeof (item as PluginTransferFormatSpec).decode !== 'function'
      ) {
        continue;
      }
      seenFormats.add(item);
      const fmt = item as PluginTransferFormatSpec;
      const priority =
        typeof fmt.priority === 'number' && Number.isFinite(fmt.priority)
          ? fmt.priority
          : 0;
      collected.push({ fmt, order, ownerHandle, priority });
      order += 1;
    }
  };

  const scanDependencies = (deps: unknown, fallbackOwner: unknown) => {
    if (!Array.isArray(deps)) return;
    for (const dep of deps) {
      if (!dep || typeof dep !== 'object' || seenDeps.has(dep)) continue;
      seenDeps.add(dep);
      const depRec = dep as Record<string, unknown>;
      const depHandle =
        depRec.handle && typeof depRec.handle === 'object'
          ? depRec.handle
          : dep;
      const depSpec =
        (depRec.spec && typeof depRec.spec === 'object'
          ? (depRec.spec as Record<string, unknown>)
          : undefined) ??
        ((depHandle as { readonly spec?: unknown }).spec &&
        typeof (depHandle as { readonly spec?: unknown }).spec === 'object'
          ? (depHandle as { readonly spec: Record<string, unknown> }).spec
          : undefined);
      const owner = depSpec ? depHandle : fallbackOwner;
      addFormatList(depRec.formats, owner);
      addFormatList(depRec.dataTransferFormats, owner);
      if (depSpec) {
        addFormatList(depSpec.dataTransferFormats, owner);
        addFormatList(depSpec.formats, owner);
        scanDependencies(depSpec.dependencies, owner);
      }
    }
  };

  for (const entry of editor.kit.pluginsOrdered) {
    const spec = entry.handle.spec as unknown as Record<string, unknown>;
    const opts = entry.options;
    addFormatList(spec.dataTransferFormats, entry.handle);
    addFormatList(spec.formats, entry.handle);
    addFormatList(opts.dataTransferFormats, entry.handle);
    scanDependencies(spec.dependencies, entry.handle);
  }

  if (collected.length === 0) return null;
  collected.sort((a, b) => b.priority - a.priority || a.order - b.order);

  const typesList: readonly string[] = Array.isArray(dataTransfer.types)
    ? dataTransfer.types
    : dataTransfer.types &&
        typeof (dataTransfer.types as Iterable<string>)[Symbol.iterator] ===
          'function'
      ? Array.from(dataTransfer.types as Iterable<string>)
      : [];
  const snapshot = {
    files: dataTransfer.files ?? { item: () => null, length: 0 },
    getData: (type: string) => dataTransfer.getData?.(type) ?? '',
    types: typesList,
  };

  const registry = {
    get: (target: unknown) => {
      if (typeof target === 'string') {
        return editor.kit.pluginsByKey.get(target);
      }
      if (target && typeof target === 'object') {
        const rec = target as {
          readonly handle?: { readonly key?: string };
          readonly key?: string;
        };
        const key = rec.handle?.key ?? rec.key;
        return key ? editor.kit.pluginsByKey.get(key) : undefined;
      }
      return undefined;
    },
    has: (target: unknown) => Boolean(registry.get(target)),
    type: (target: unknown): string | undefined => {
      if (typeof target === 'string') {
        const entry = editor.kit.pluginsByKey.get(target);
        return entry?.handle.spec.node?.type ?? (entry ? target : undefined);
      }
      if (target && typeof target === 'object') {
        const rec = target as {
          readonly handle?: {
            readonly key?: string;
            readonly spec?: { readonly node?: { readonly type?: string } };
          };
          readonly key?: string;
          readonly schema?: { readonly type?: string };
          readonly spec?: { readonly node?: { readonly type?: string } };
        };
        const key = rec.handle?.key ?? rec.key;
        const entry = key ? editor.kit.pluginsByKey.get(key) : undefined;
        if (entry) {
          const schemaElType = (
            entry.handle.spec.schema as
              | { readonly element?: { readonly type?: unknown } }
              | undefined
          )?.element?.type;
          return (
            entry.handle.spec.node?.type ??
            (typeof schemaElType === 'string' ? schemaElType : undefined) ??
            entry.key
          );
        }
        return (
          rec.schema?.type ??
          rec.handle?.spec?.node?.type ??
          rec.spec?.node?.type ??
          key
        );
      }
      return undefined;
    },
  };

  const reportDecodeError = (error: unknown) => {
    try {
      if (onError) {
        onError(error);
      } else {
        console.error('[platejs] dataTransferFormat decode error:', error);
      }
    } catch {
      // Ignore logging failures in restricted environments.
    }
  };

  for (const { fmt, ownerHandle } of collected) {
    const mime = fmt.mimeType;
    if (!mime) continue;
    const data = snapshot.getData(mime);
    if (!data) continue;

    let pluginState: unknown;
    try {
      const inst = (
        editor as unknown as {
          readonly plugin?: (h: unknown) => {
            readonly state?: { readonly get?: () => unknown };
            readonly store?: { readonly get?: () => unknown };
          };
        }
      ).plugin?.(ownerHandle);
      pluginState = inst?.store?.get?.() ?? inst?.state?.get?.();
    } catch {
      pluginState = undefined;
    }

    const ctx = {
      data,
      editor,
      mimeType: mime,
      pluginState,
      registry,
      report: () => {},
      snapshot,
      state: editor.read,
    };

    if (typeof fmt.accept === 'function') {
      try {
        if (!fmt.accept(ctx)) continue;
      } catch (error) {
        reportDecodeError(error);
        continue;
      }
    }

    try {
      const decoded = fmt.decode?.(ctx);
      if (
        decoded !== null &&
        decoded !== undefined &&
        typeof decoded === 'object'
      ) {
        const asSerializable = decoded as { readonly toJSON?: () => unknown };
        return typeof asSerializable.toJSON === 'function'
          ? asSerializable.toJSON()
          : decoded;
      }
    } catch (error) {
      reportDecodeError(error);
    }
  }

  return null;
}

const decodeBasicClipboardEntities = (raw: string): string =>
  raw
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16))
    )
    .replace(/&#(\d+);/g, (_, dec: string) =>
      String.fromCodePoint(Number.parseInt(dec, 10))
    )
    .replaceAll('&nbsp;', '\u00A0')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&apos;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');

const isPlainTextClipboardHtml = (html: string, text: string): boolean => {
  if (!text) return false;
  if (html === text) return true;
  if (!/<[a-z!/]/i.test(html)) return true;
  const fragMatch = /<!--StartFragment-->([\s\S]*?)<!--EndFragment-->/i.exec(
    html
  );
  const candidate = fragMatch ? fragMatch[1] : html;
  const stripped = candidate
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!doctype[^>]*>/gi, '')
    .replace(/<meta\b[^>]*>/gi, '')
    .replace(/<\/?(?:html|head|body)\s*>/gi, '');
  if (/<[a-z!/]/i.test(stripped)) return false;
  return (
    decodeBasicClipboardEntities(stripped).replace(/\r\n?/g, '\n') ===
    text.replace(/\r\n?/g, '\n')
  );
};

function resolvePathTarget(
  read: EditorRead,
  at: Path | Descendant | undefined,
  targetRoot?: string,
  fallback: Path | null = null
): Path | null {
  if (!at) return fallback;
  return Array.isArray(at)
    ? (at as Path)
    : (read.nodes.path(at, targetRoot) ?? fallback);
}

function resolveLocationTarget(
  read: EditorRead,
  at: unknown,
  targetRoot?: string
): unknown {
  if (at === undefined || at === null) return null;
  if (Array.isArray(at) || isRangeLike(at) || isPointLike(at)) return at;
  return typeof at === 'object'
    ? read.nodes.path(at as Descendant, targetRoot)
    : null;
}

const BLOCKED_AT = Symbol('blocked');

function resolveAtOpts(
  rt: EditorSurfaceRuntime,
  read: EditorRead,
  opts: unknown,
  targetRoot?: string
): unknown {
  if (
    opts &&
    typeof opts === 'object' &&
    'at' in opts &&
    (opts as { at?: unknown }).at !== undefined
  ) {
    const rec = opts as Record<string, unknown>;
    const eff = resolveLocationTarget(read, rec.at, targetRoot);
    return eff ? { ...rec, at: eff } : BLOCKED_AT;
  }
  return rt.isProjected() && !read.selection() ? BLOCKED_AT : opts;
}

const ACTIVE_INPUT_RULE_EDITORS = new WeakSet<object>();

function isPointInsidePlainTextBlock(
  editor: Editor,
  read: EditorRead,
  point: Point,
  root?: string
): boolean {
  const { schema } = editor.kit;
  for (let depth = point.path.length - 1; depth >= 1; depth -= 1) {
    const anc = read.node(point.path.slice(0, depth), root);
    if (!anc || !isElementNode(anc)) continue;
    if (
      anc.type === 'codeBlock' ||
      anc.type === 'code_block' ||
      anc.type === 'codeLine' ||
      anc.type === 'code_line' ||
      schema.getElementSlicePolicy?.(anc.type)?.plainText === true
    ) {
      return true;
    }
  }
  return false;
}

function runKitInputRules(
  editor: Editor,
  read: EditorRead,
  trigger: 'insert' | 'paste',
  point: Point,
  root?: string,
  overrideText?: string
): boolean {
  const rules = editor.kit.inputRules;
  if (rules.length === 0 || ACTIVE_INPUT_RULE_EDITORS.has(editor)) return false;
  if (isPointInsidePlainTextBlock(editor, read, point, root)) return false;
  let textToMatch: string;
  if (trigger === 'paste') {
    if (typeof overrideText !== 'string' || overrideText.length === 0) {
      return false;
    }
    textToMatch = overrideText;
  } else {
    const leaf = read.node(point.path, root);
    if (!leaf || !isTextNode(leaf)) return false;
    textToMatch = leaf.text.slice(0, point.offset);
  }
  ACTIVE_INPUT_RULE_EDITORS.add(editor);
  try {
    for (const rule of rules) {
      if (
        !rule ||
        !(rule.match instanceof RegExp) ||
        typeof rule.run !== 'function'
      ) {
        continue;
      }
      const ruleTrigger = (rule as { readonly on?: string }).on ?? 'insert';
      const matchesTrigger =
        trigger === 'paste'
          ? ruleTrigger === 'paste'
          : ruleTrigger === 'insert' || ruleTrigger === 'type';
      if (!matchesTrigger) continue;
      const match = textToMatch.match(rule.match);
      if (match && rule.run(editor, match, point)) return true;
    }
    return false;
  } finally {
    ACTIVE_INPUT_RULE_EDITORS.delete(editor);
  }
}

const isSimpleLinkOrParagraphClipboardHtml = (
  html: string,
  plainText: string
): boolean => {
  if (!plainText) return false;
  const trimmedPlain = plainText.trim();
  if (trimmedPlain.length === 0) return false;
  const fragMatch = /<!--StartFragment-->([\s\S]*?)<!--EndFragment-->/i.exec(
    html
  );
  const candidate = fragMatch ? fragMatch[1] : html;
  const withoutBoilerplate = candidate
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!doctype[^>]*>/gi, '')
    .replace(/<meta\b[^>]*>/gi, '')
    .replace(/<\/?(?:html|head|body)\s*>/gi, '');
  const hrefMatch = /<a\b[^>]*\bhref=(?:"([^"]*)"|'([^']*)')[^>]*>/i.exec(
    withoutBoilerplate
  );
  const href = hrefMatch
    ? decodeBasicClipboardEntities(hrefMatch[1] ?? hrefMatch[2] ?? '').trim()
    : null;
  const stripped = withoutBoilerplate
    .replace(/<\/?(?:p|div|span)\b[^>]*>/gi, '')
    .replace(/<\/?a\b[^>]*>/gi, '');
  if (/<[a-z!/]/i.test(stripped)) return false;
  const decoded = decodeBasicClipboardEntities(stripped)
    .replace(/\r\n?/g, '\n')
    .trim();
  if (decoded !== trimmedPlain) return false;
  if (href !== null && href !== trimmedPlain) return false;
  return true;
};

function runTextDelete(
  rt: EditorSurfaceRuntime,
  read: EditorRead,
  exec: (fn: (t: Transaction) => void) => Commit | null,
  pathOrOpts?: Path | Record<string, unknown>,
  offset?: number,
  length?: number,
  root?: string
): Commit | null {
  if (rt.isWriteBlocked()) return null;
  const targetRoot = root ?? rt.scopedRoot;
  return exec(() =>
    rt.runWithCommandMiddleware('delete', pathOrOpts, (resolvedInput) =>
      exec((t) => {
        if (Array.isArray(resolvedInput)) {
          t.text.delete(resolvedInput as Path, offset, length, targetRoot);
          return;
        }
        const nextOpts = resolveAtOpts(rt, read, resolvedInput, targetRoot);
        if (nextOpts !== BLOCKED_AT) {
          t.text.delete(nextOpts, offset, length, targetRoot);
        }
      })
    )
  );
}

function runTextInsert(
  rt: EditorSurfaceRuntime,
  read: EditorRead,
  exec: (fn: (t: Transaction) => void) => Commit | null,
  pathOrText: Path | string,
  offsetOrOpts?: number | Record<string, unknown>,
  text?: string,
  root?: string
): Commit | null {
  if (rt.isWriteBlocked()) return null;
  const targetRoot = root ?? rt.scopedRoot;
  const isStringForm = typeof pathOrText === 'string';
  const commit = exec(() =>
    rt.runWithCommandMiddleware(
      'insertText',
      isStringForm ? pathOrText : text,
      (resolvedInput) =>
        exec((t) => {
          if (!isStringForm) {
            t.text.insert(
              pathOrText,
              offsetOrOpts,
              typeof resolvedInput === 'string' ? resolvedInput : text,
              targetRoot
            );
            return;
          }
          const nextOpts = resolveAtOpts(rt, read, offsetOrOpts, targetRoot);
          if (nextOpts !== BLOCKED_AT) {
            t.text.insert(
              typeof resolvedInput === 'string' ? resolvedInput : pathOrText,
              nextOpts,
              text,
              targetRoot
            );
          }
        })
    )
  );
  if (commit !== null) {
    const ed = rt.getEditor();
    if (ed.kit.inputRules.length > 0) {
      const sel =
        commit.selectionAfter?.kind === 'text'
          ? commit.selectionAfter
          : read.selection();
      if (sel?.kind === 'text') {
        const ptRoot = sel.root ?? targetRoot;
        runKitInputRules(ed, read, 'insert', sel.focus, ptRoot);
      }
    }
  }
  return commit;
}

const SEMANTIC_COMMAND_META: CommitMeta = Object.freeze({
  tags: Object.freeze(['semantic-command']),
});

export function createEditorUpdate(
  rt: EditorSurfaceRuntime,
  read: EditorRead,
  boundMeta?: CommitMeta
): EditorUpdateHelper {
  const { scopedRoot } = rt;
  const mergeMeta = (extra?: CommitMeta): CommitMeta | undefined => {
    if (!boundMeta && !extra) return undefined;
    if (!boundMeta) return extra;
    if (!extra) return boundMeta;
    const mergedTags =
      boundMeta.tags || extra.tags
        ? [...toMetaTags(boundMeta.tags), ...toMetaTags(extra.tags)]
        : undefined;
    return {
      ...boundMeta,
      ...extra,
      ...(mergedTags ? { tags: mergedTags } : {}),
    };
  };
  const runScoped = (
    fn: (t: Transaction) => void,
    extra?: CommitMeta
  ): Commit | null =>
    rt.isWriteBlocked() && !rt.allowReadOnlyLensTx
      ? null
      : rt.tx(fn, mergeMeta(extra));
  const runSemantic = (
    fn: (t: Transaction) => void,
    extra?: CommitMeta
  ): Commit | null =>
    runScoped(
      fn,
      extra
        ? {
            ...extra,
            tags: [...toMetaTags(extra.tags), 'semantic-command'],
          }
        : SEMANTIC_COMMAND_META
    );
  const runAtPath = (
    at: Path | Descendant | undefined,
    root: string | undefined,
    fn: (t: Transaction, path: Path, targetRoot: string | undefined) => void,
    fallback: Path | null = null
  ) =>
    runSemantic((t) => {
      const targetRoot = root ?? scopedRoot;
      const resolved = resolvePathTarget(read, at, targetRoot, fallback);
      if (resolved) fn(t, resolved, targetRoot);
    });
  const runHistoryScope = (
    override: ((fn: () => void) => void) | undefined,
    flag: { readonly merge?: boolean; readonly save?: boolean },
    fn: () => void
  ) => {
    if (rt.isWriteBlocked()) return;
    if (override) {
      override(fn);
      return;
    }
    rt.historyMetaStack?.push(flag);
    try {
      fn();
    } finally {
      rt.historyMetaStack?.pop();
    }
  };

  const runUpdate = (
    fn: (t: Transaction) => unknown,
    extra?: CommitMeta
  ): unknown => {
    let result: unknown;
    const commit = runScoped((t) => {
      result = fn(t);
    }, extra);
    if (commit === null) {
      if (rt.isWriteBlocked() || rt.getLastRefusal?.() !== undefined) {
        return result !== undefined ? undefined : null;
      }
      if (result !== undefined) return result;
      return null;
    }
    return result !== undefined ? result : commit;
  };

  const COMMAND_CANCELLED = new Error('command-cancelled');
  const executeCommand = (cmd: unknown, input?: unknown): unknown => {
    if (rt.isWriteBlocked()) return false;
    if (cmd === 'insertData') {
      return rt.getEditor().api.dom.clipboard.insertData(input as any);
    }
    if (typeof cmd === 'function') {
      return (cmd as (editor: Editor, input?: unknown) => unknown)(
        rt.getEditor(),
        input
      );
    }
    const spec =
      cmd && typeof cmd === 'object'
        ? (cmd as { readonly spec?: { readonly build?: unknown } }).spec
        : undefined;
    if (typeof spec?.build !== 'function') return false;
    const build = spec.build as (ctx: {
      readonly editor: Editor;
      readonly input: unknown;
      readonly state: unknown;
    }) => unknown;
    const editor = rt.getEditor();
    try {
      let applied = false;
      const commit = runSemantic((t) => {
        const txState = new Proxy(
          read as unknown as Record<PropertyKey, unknown>,
          {
            get(target, prop, receiver) {
              if (prop === 'transaction') {
                return (fn: (tx: Transaction) => void) => {
                  fn(t);
                  return { __txSpec: true };
                };
              }
              return Reflect.get(target, prop, receiver);
            },
          }
        );
        const built = build({ editor, input, state: txState });
        if (built === false || built === null || built === undefined) {
          throw COMMAND_CANCELLED;
        }
        applied = true;
      });
      if (!applied) return false;
      return commit !== null;
    } catch (error) {
      if (error === COMMAND_CANCELLED) return false;
      throw error;
    }
  };

  const updateHelper = Object.assign(
    ((
      fnOrOptions: ((tx: Transaction) => unknown) | CommitMeta,
      maybeFn?: (tx: Transaction) => unknown
    ): unknown => {
      if (typeof fnOrOptions === 'function') return runUpdate(fnOrOptions);
      if (typeof maybeFn === 'function') return runUpdate(maybeFn, fnOrOptions);
      return createEditorUpdate(rt, read, mergeMeta(fnOrOptions));
    }) as EditorUpdateHelper,
    {
      break: {
        insert: (opts?: Record<string, unknown>) =>
          rt.isWriteBlocked()
            ? null
            : rt.runWithCommandMiddleware('insertBreak', opts, () =>
                runSemantic((t) => {
                  t.break.insert(opts);
                })
              ),
      },
      command: Object.assign(executeCommand, {}),
      history: {
        newBatch: () => {
          if (!rt.isWriteBlocked()) rt.historyMetaStack?.push({ merge: false });
        },
        skip: () => {
          if (!rt.isWriteBlocked()) rt.historyMetaStack?.push({ save: false });
        },
        withoutMerging: (fn: () => void) =>
          runHistoryScope(rt.withoutMerging, { merge: false }, fn),
        withoutSaving: (fn: () => void) =>
          runHistoryScope(rt.withoutSaving, { save: false }, fn),
      },
      marks: {
        add: (
          keyOrMap: string | Readonly<Record<string, unknown>>,
          value: unknown = true
        ) =>
          runSemantic((t) => {
            t.marks.add(keyOrMap, value);
          }),
        remove: (key: string) =>
          runSemantic((t) => {
            t.marks.remove(key);
          }),
        set: (
          path: Path,
          marks: Readonly<Record<string, unknown>>,
          root?: string
        ) =>
          runAtPath(path, root, (t, resolved, targetRoot) =>
            t.setLeafMarks(resolved, marks, targetRoot)
          ),
        setStored: (marks: Readonly<Record<string, unknown>> | null) =>
          runSemantic((t) => {
            t.marks.setStored(marks);
          }),
        toggle: (key: string, value: unknown = true) =>
          runSemantic((t) => {
            t.marks.toggle(key, value);
          }),
      },
      nodes: {
        insert: (
          nodes: Descendant | readonly Descendant[],
          opts?: { readonly at?: any; readonly root?: string }
        ) =>
          runSemantic((t) => {
            const targetRoot = opts?.root ?? scopedRoot;
            const resolvedOpts =
              targetRoot !== undefined ? { ...opts, root: targetRoot } : opts;
            t.nodes.insert(nodes, resolvedOpts);
          }),
        merge: (opts?: { readonly at?: any; readonly root?: string }) =>
          runSemantic((t) => {
            const targetRoot = opts?.root ?? scopedRoot;
            const resolvedOpts =
              targetRoot !== undefined ? { ...opts, root: targetRoot } : opts;
            t.nodes.merge(resolvedOpts);
          }),
        move: (opts: {
          readonly at?: any;
          readonly root?: string;
          readonly to: any;
        }) =>
          runSemantic((t) => {
            const targetRoot = opts?.root ?? scopedRoot;
            const resolvedOpts =
              targetRoot !== undefined ? { ...opts, root: targetRoot } : opts;
            t.nodes.move(resolvedOpts);
          }),
        remove: (opts?: { readonly at?: any; readonly root?: string }) =>
          runSemantic((t) => {
            const targetRoot = opts?.root ?? scopedRoot;
            const resolvedOpts =
              targetRoot !== undefined ? { ...opts, root: targetRoot } : opts;
            t.nodes.remove(resolvedOpts);
          }),
        set: (
          props: Readonly<Record<string, unknown>>,
          opts?: { readonly at?: any; readonly root?: string }
        ) =>
          runSemantic((t) => {
            const targetRoot = opts?.root ?? scopedRoot;
            const resolvedOpts =
              targetRoot !== undefined ? { ...opts, root: targetRoot } : opts;
            t.nodes.set(props, resolvedOpts);
          }),
        split: (opts?: {
          readonly always?: boolean;
          readonly at?: any;
          readonly position?: number;
          readonly root?: string;
        }) =>
          runSemantic((t) => {
            const targetRoot = opts?.root ?? scopedRoot;
            const resolvedOpts =
              targetRoot !== undefined ? { ...opts, root: targetRoot } : opts;
            t.nodes.split(resolvedOpts);
          }),
        unset: (
          keys: string | readonly string[],
          opts?: { readonly at?: any; readonly root?: string }
        ) =>
          runSemantic((t) => {
            const targetRoot = opts?.root ?? scopedRoot;
            const resolvedOpts =
              targetRoot !== undefined ? { ...opts, root: targetRoot } : opts;
            t.nodes.unset(keys, resolvedOpts);
          }),
      },
      plugins: {
        install: (...plugins: any[]) => rt.getEditor().install?.(...plugins),
        reconfigure: (slotOrPlugin: any, next?: any) => {
          if (rt.isWriteBlocked() || next === undefined) {
            return;
          }
          reconfigureEditorPlugins(rt.getEditor(), slotOrPlugin, next);
        },
      },
      result: <T>(
        fnOrOptions: ((tx: Transaction) => T) | CommitMeta,
        maybeFn?: (tx: Transaction) => T
      ): EditorUpdateResult<T> => {
        if (rt.isWriteBlocked()) {
          return {
            commit: null,
            reason: rt.isDestroyed() ? 'destroyed' : 'read-only',
            status: 'refused',
          };
        }
        let out!: T;
        const fn = typeof fnOrOptions === 'function' ? fnOrOptions : maybeFn;
        const extra =
          typeof fnOrOptions === 'function' ? undefined : fnOrOptions;
        const commit =
          typeof fn === 'function'
            ? runScoped((t) => {
                out = fn(t);
              }, extra)
            : null;
        if (commit) {
          return { status: 'committed', value: out };
        }
        const refusal = rt.getLastRefusal?.();
        return {
          ...(refusal !== undefined ? { refusal } : {}),
          status: refusal !== undefined ? 'refused' : 'unchanged',
          value: out,
        };
      },
      selection: {
        collapse: (opts?: {
          readonly edge?: 'anchor' | 'end' | 'focus' | 'start';
        }) =>
          runScoped((t) => {
            t.selection.collapse(opts);
          }),
        move: (opts?: {
          readonly distance?: number;
          readonly edge?: 'anchor' | 'end' | 'focus' | 'start';
          readonly reverse?: boolean;
          readonly unit?: 'block' | 'character' | 'line' | 'offset' | 'word';
        }) =>
          runScoped((t) => {
            t.selection.move(opts);
          }),
        set: (selection: Selection | null) =>
          runScoped((t) => t.setSelection(selection)),
        setNodes: (
          targets: readonly any[],
          opts?: Readonly<Record<string, unknown>>
        ) =>
          runScoped((t) => {
            t.selection.setNodes(targets, opts);
          }),
      },
      slice: {
        delete: (opts?: Record<string, unknown>) =>
          rt.isWriteBlocked()
            ? null
            : runSemantic(() =>
                rt.runWithCommandMiddleware('deleteSlice', opts, () =>
                  runSemantic((t) => {
                    t.slice.delete(opts);
                  })
                )
              ),
        replace: (slice: any, opts?: Record<string, unknown>) => {
          if (rt.isWriteBlocked()) return null;
          return runSemantic(() =>
            rt.runWithCommandMiddleware(
              'replaceSlice',
              { ...opts, slice },
              (resolved) => {
                const rec = resolved as { readonly slice?: any } & Record<
                  string,
                  unknown
                >;
                const nextSlice = rec && 'slice' in rec ? rec.slice : slice;
                return runSemantic((t) => {
                  t.slice.replace(nextSlice, rec ?? opts);
                });
              }
            )
          );
        },
      },
      text: {
        delete: (...args: [any?, any?, any?, any?]) =>
          runTextDelete(rt, read, runSemantic, ...args),
        deleteBackward: (opts?: Record<string, unknown>) =>
          rt.isWriteBlocked()
            ? null
            : runSemantic(() =>
                rt.runWithCommandMiddleware('delete', opts, () =>
                  runSemantic((t) => {
                    t.text.deleteBackward(opts);
                  })
                )
              ),
        deleteForward: (opts?: Record<string, unknown>) =>
          rt.isWriteBlocked()
            ? null
            : runSemantic(() =>
                rt.runWithCommandMiddleware('delete', opts, () =>
                  runSemantic((t) => {
                    t.text.deleteForward(opts);
                  })
                )
              ),
        insert: (...args: [any, any?, any?, any?]) =>
          runTextInsert(rt, read, runSemantic, ...args),
      },
      value: {
        repair: () => runScoped((t) => t.value.repair()),
        replace: (next: DocumentValue | readonly Descendant[]) =>
          runScoped((t) => t.value.replace(next)),
      },
    }
  );
  return new Proxy(updateHelper as unknown as Record<PropertyKey, unknown>, {
    get(target, prop, receiver) {
      if (prop in target) {
        return Reflect.get(target, prop, receiver);
      }
      if (typeof prop === 'string' && prop !== 'then' && prop !== 'toJSON') {
        const ed = rt.getEditor();
        const entry = ed?.kit?.pluginsByKey?.get(prop);
        if (entry?.handle) {
          const inst = ed.plugin(entry.handle);
          if (inst?.installed) {
            return {
              ...(inst.commands as Record<string, unknown>),
              ...(inst.update as Record<string, unknown>),
            };
          }
        }
      }
      return undefined;
    },
  }) as unknown as EditorUpdateHelper;
}

const DOM_NULL_METHODS =
  'editable findEventRange resolveDOMNode resolveDOMPoint resolveDOMRange resolveEventRange resolveNode resolveRange resolveRangeRect resolveWindow root scroll toDOMNode toDOMRange toEditorRange toNode toPath'.split(
    ' '
  );

const ROOT_TX_METHODS =
  'deleteText insertNodes insertText joinNodes removeNodes setLeafMarks setNodeProps'.split(
    ' '
  );

export function createEditorApi(
  rt: EditorSurfaceRuntime,
  read: EditorRead
): EditorApi {
  const { scopedRoot } = rt;
  const getPort = <T>(token: any): T | undefined => {
    if (rt.isDestroyed()) return undefined;
    const ed = rt.getEditor();
    return ed ? ed.getPort(token) : rt.getSession().getPort(token);
  };
  const getDomPort = () => getPort<any>(DOMHostPort);
  const runTx = (fn: (t: Transaction) => void): Commit | null =>
    rt.isWriteBlocked() ? null : rt.tx(fn);
  const runSemanticTx = (fn: (t: Transaction) => void): Commit | null =>
    rt.isWriteBlocked() ? null : rt.tx(fn, SEMANTIC_COMMAND_META);
  const serializeNodesToHtml = (nodes: readonly Descendant[]): string => {
    const codec = getPort<any>(HtmlCodecPort);
    if (codec) return codec.serialize(nodes);
    const { kit } = rt.getEditor();
    const htmlCodecs = kit.codecs.get('html');

    const serializeLeaf = (
      leaf: Descendant & { readonly text: string }
    ): string => {
      let inner = escapeBasicHtml(leaf.text);
      const handledMarks = new Set<string>();
      if (htmlCodecs) {
        for (const [codecKey, rawCodec] of htmlCodecs) {
          if (!rawCodec || typeof rawCodec !== 'object') continue;
          const desc = rawCodec as HtmlCodecDescriptor;
          if (!desc.__isMark) continue;
          const markKey = desc.__key ?? codecKey;
          const val = (leaf as Record<string, unknown>)[markKey];
          if (val === undefined || val === null || val === false) continue;
          if (typeof desc.encode === 'function') {
            try {
              const encoded = desc.encode({
                leaf,
                marks: leaf,
                preserve: () => {},
                value: val,
              });
              if (typeof encoded === 'string') {
                inner = encoded;
                handledMarks.add(markKey);
              } else if (encoded && typeof encoded === 'object') {
                const rec = encoded as Record<string, unknown>;
                const tag =
                  typeof rec.tag === 'string' &&
                  SAFE_SERIALIZE_TAG_RE.test(rec.tag)
                    ? rec.tag.toLowerCase()
                    : 'span';
                inner = `<${tag}${formatEncodedAttrs(rec)}>${inner}</${tag}>`;
                handledMarks.add(markKey);
              }
            } catch {
              // Fall back to default serialization on encode error.
            }
          }
        }
      }
      for (const [markKey, tag] of STANDARD_MARK_TAGS) {
        if (
          !handledMarks.has(markKey) &&
          (leaf as Record<string, unknown>)[markKey]
        ) {
          inner = `<${tag}>${inner}</${tag}>`;
          handledMarks.add(markKey);
        }
      }
      const styleParts: string[] = [];
      const styleMarkMap: ReadonlyArray<readonly [string, string]> = [
        ['fontSize', 'font-size'],
        ['color', 'color'],
        ['backgroundColor', 'background-color'],
        ['fontFamily', 'font-family'],
      ];
      for (const [markKey, cssProp] of styleMarkMap) {
        const val = (leaf as Record<string, unknown>)[markKey];
        if (
          !handledMarks.has(markKey) &&
          typeof val === 'string' &&
          val.length > 0
        ) {
          styleParts.push(`${cssProp}: ${val}`);
        }
      }
      if (styleParts.length > 0) {
        inner = `<span style="${escapeHtmlAttr(styleParts.join('; '))}">${inner}</span>`;
      }
      return inner;
    };

    const applyElementPropertyCodecs = (
      n: ElementNode,
      html: string
    ): string => {
      if (!htmlCodecs || html.length === 0) return html;
      let extraAttrs = '';
      for (const [codecKey, rawCodec] of htmlCodecs) {
        if (!rawCodec || typeof rawCodec !== 'object') continue;
        const desc = rawCodec as HtmlCodecDescriptor;
        if (!desc.__isMark || typeof desc.encode !== 'function') continue;
        const propKey = desc.__key ?? codecKey;
        const val = (n as Record<string, unknown>)[propKey];
        if (val === undefined || val === null || val === false) continue;
        try {
          const encoded = desc.encode({
            element: n,
            node: n,
            preserve: () => {},
            value: val,
          });
          if (encoded && typeof encoded === 'object') {
            extraAttrs += formatEncodedAttrs(
              encoded as Record<string, unknown>
            );
          }
        } catch {
          // Ignore failing property encoders.
        }
      }
      if (!extraAttrs) return html;
      const closeIdx = html.indexOf('>');
      if (closeIdx <= 0) return html;
      return `${html.slice(0, closeIdx)}${extraAttrs}${html.slice(closeIdx)}`;
    };

    const serializeNode = (n: Descendant, index: number): string => {
      if (isTextNode(n)) return serializeLeaf(n);
      const childrenHtml = n.children
        .map((c, ci) => serializeNode(c, ci))
        .join('');
      const elCodec = htmlCodecs?.get(n.type);
      if (elCodec && !elCodec.__isMark) {
        if (typeof elCodec.serialize === 'function') {
          try {
            const res = elCodec.serialize(n, { childrenHtml });
            if (typeof res === 'string') {
              return applyElementPropertyCodecs(n, res);
            }
          } catch {
            // Fall through to generic serialization
          }
        }
        if (typeof elCodec.encode === 'function') {
          try {
            const encoded = elCodec.encode({
              childrenHtml,
              content: childrenHtml,
              element: n,
              node: n,
              preserve: () => {},
            });
            if (typeof encoded === 'string') {
              return applyElementPropertyCodecs(n, encoded);
            }
            if (encoded && typeof encoded === 'object') {
              const rec = encoded as Record<string, unknown>;
              const tag =
                typeof rec.tag === 'string' &&
                SAFE_SERIALIZE_TAG_RE.test(rec.tag)
                  ? rec.tag.toLowerCase()
                  : 'div';
              const attrsStr = formatEncodedAttrs(rec);
              let innerHtml = childrenHtml;
              if (typeof rec.children === 'string') {
                innerHtml = rec.children;
              } else if (Array.isArray(rec.children)) {
                innerHtml = (rec.children as readonly unknown[])
                  .map((part) => {
                    if (typeof part === 'string') return part;
                    if (
                      part &&
                      typeof part === 'object' &&
                      typeof (part as { readonly text?: unknown }).text ===
                        'string'
                    ) {
                      return escapeBasicHtml(
                        (part as { readonly text: string }).text
                      );
                    }
                    return '';
                  })
                  .join('');
              }
              const base = VOID_SERIALIZE_TAGS.has(tag)
                ? `<${tag}${attrsStr}>`
                : `<${tag}${attrsStr}>${innerHtml}</${tag}>`;
              return applyElementPropertyCodecs(n, base);
            }
          } catch {
            // Fall through to generic serialization
          }
        }
      }
      if (n.type === 'link' || n.type === 'a') {
        const safeHref = typeof n.url === 'string' ? sanitizeUrl(n.url) : null;
        const targetAttr =
          typeof n.target === 'string' && n.target.length > 0
            ? ` target="${escapeHtmlAttr(n.target)}"`
            : '';
        const hrefAttr = safeHref ? ` href="${escapeHtmlAttr(safeHref)}"` : '';
        return applyElementPropertyCodecs(
          n,
          `<a${hrefAttr}${targetAttr}>${childrenHtml}</a>`
        );
      }
      if (n.type === 'paragraph' || n.type === 'p') {
        return applyElementPropertyCodecs(n, `<p>${childrenHtml}</p>`);
      }
      if (n.type === 'table') {
        return `<table>${childrenHtml}</table>`;
      }
      if (n.type === 'tr' || n.type === 'tableRow' || n.type === 'table-row') {
        return `<tr>${childrenHtml}</tr>`;
      }
      if (
        n.type === 'td' ||
        n.type === 'th' ||
        n.type === 'tableCell' ||
        n.type === 'tableHeader' ||
        n.type === 'table-cell' ||
        n.type === 'table-header'
      ) {
        const tag =
          n.type === 'th' ||
          n.type === 'tableHeader' ||
          n.type === 'table-header' ||
          n.header === true
            ? 'th'
            : 'td';
        return `<${tag}>${childrenHtml}</${tag}>`;
      }
      return renderNodeToHtml(n, [index], {
        includeEditorAttrs: false,
        kit,
      });
    };

    return nodes.map((n, i) => serializeNode(n, i)).join('');
  };
  const adaptParsedHtmlNodes = (
    nodes: readonly Descendant[]
  ): readonly Descendant[] => {
    const schemaNodes = rt.getEditor().kit.schema.nodes;
    const useHeadingLevel =
      schemaNodes.has('heading') && !schemaNodes.has('h1');
    const useTableCell =
      (schemaNodes.has('tableCell') || schemaNodes.has('table')) &&
      !schemaNodes.has('td');
    const useTableRow =
      (schemaNodes.has('tableRow') || schemaNodes.has('table')) &&
      !schemaNodes.has('tr');
    const useImageName = schemaNodes.has('image') && !schemaNodes.has('img');
    const mapNode = (node: Descendant): Descendant => {
      if (!isElementNode(node)) return node;
      const mappedChildren = node.children.map(mapNode);
      if (useHeadingLevel && /^h[1-6]$/.test(node.type)) {
        return {
          ...node,
          children: mappedChildren,
          level: Number(node.type.slice(1)),
          type: 'heading',
        };
      }
      if (useTableCell && (node.type === 'td' || node.type === 'th')) {
        return {
          ...node,
          children: mappedChildren,
          ...(node.type === 'th' ? { header: true } : {}),
          type: 'tableCell',
        };
      }
      if (useTableRow && node.type === 'tr') {
        return {
          ...node,
          children: mappedChildren,
          type: 'tableRow',
        };
      }
      if (useImageName && node.type === 'img') {
        return {
          ...node,
          children: mappedChildren,
          type: 'image',
        };
      }
      if (mappedChildren === node.children) return node;
      return { ...node, children: mappedChildren };
    };
    return nodes.map(mapNode);
  };
  const decodeClipboardSlicePayload = (
    raw: string
  ): Record<string, unknown> | null => {
    const tryParseObj = (text: string): Record<string, unknown> | null => {
      try {
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return null;
        }
        const rec = parsed as Record<string, unknown>;
        if (
          rec.slice &&
          typeof rec.slice === 'object' &&
          !Array.isArray(rec.slice)
        ) {
          return rec.slice as Record<string, unknown>;
        }
        if (Array.isArray(rec.content) || Array.isArray(rec.fragment)) {
          return rec;
        }
        return rec;
      } catch {
        return null;
      }
    };
    const direct = tryParseObj(raw);
    if (direct) return direct;
    try {
      let bytes = '';
      if (typeof globalThis.atob === 'function') {
        const binary = globalThis.atob(raw);
        if (typeof globalThis.TextDecoder === 'function') {
          const arr = new Uint8Array(binary.length);
          for (let i = 0; i < binary.length; i += 1) {
            arr[i] = binary.charCodeAt(i);
          }
          bytes = new globalThis.TextDecoder().decode(arr);
        } else {
          bytes = binary;
        }
      }
      if (!bytes) return null;
      const fromPlain = tryParseObj(bytes);
      if (fromPlain) return fromPlain;
      return tryParseObj(decodeURIComponent(bytes));
    } catch {
      return null;
    }
  };
  const parseHtmlFallback = (html: string): readonly Descendant[] => {
    const codec = getPort<any>(HtmlCodecPort);
    const { kit } = rt.getEditor();
    const htmlCodecs = kit.codecs.get('html');
    const knownMarkKeys = new Set<string>(kit.pluginsByKey.keys());
    if (htmlCodecs) {
      for (const k of htmlCodecs.keys()) knownMarkKeys.add(k);
    }
    const inlineElementTypes = new Set<string>();
    const voidElementTypes = new Set<string>();
    for (const nodeType of kit.schema.nodes.keys()) {
      if (kit.schema.isInline(nodeType)) inlineElementTypes.add(nodeType);
      if (kit.schema.isVoid(nodeType)) voidElementTypes.add(nodeType);
    }
    const allowImages =
      kit.schema.nodes.has('img') ||
      kit.schema.nodes.has('image') ||
      kit.pluginsByKey.has('img') ||
      kit.pluginsByKey.has('image');
    const rawNodes = codec
      ? codec.parse(html)
      : compileHtmlToNodes(html, {
          allowImages,
          htmlCodecs,
          inlineElementTypes,
          knownMarkKeys,
          schema: kit.schema,
          voidElementTypes,
        });
    return adaptParsedHtmlNodes(rawNodes);
  };
  const looksLikeMarkdownPaste = (text: string): boolean =>
    /!\[[^\]]*\]\([^)\s]+\)/.test(text) ||
    /(?:^|\n)#{1,6}\s+\S/.test(text) ||
    /(?:^|\n)```/.test(text);
  const parseMarkdownPaste = (md: string): readonly Descendant[] | null => {
    const mdApi = editorApi.markdown as
      | { readonly deserialize?: (input: string) => readonly Descendant[] }
      | undefined;
    if (typeof mdApi?.deserialize === 'function') {
      try {
        const nodes = mdApi.deserialize(md);
        if (Array.isArray(nodes) && nodes.length > 0) {
          return adaptParsedHtmlNodes(nodes);
        }
      } catch {
        // Fall back to lightweight image check below
      }
    }
    const imgMatch = /^!\[([^\]]*)\]\(([^)\s]+)\)\s*$/.exec(md.trim());
    if (imgMatch) {
      return adaptParsedHtmlNodes([
        {
          ...(imgMatch[1] ? { alt: imgMatch[1] } : {}),
          children: [{ text: '' }],
          type: 'img',
          url: imgMatch[2],
        },
      ]);
    }
    return null;
  };
  const isSetChildRootSlot = (elType: string, slot: string): boolean => {
    const declared = rt.getEditor().kit.schema.getElementContentRoots(elType);
    const slotSpec =
      declared && Object.hasOwn(declared, slot) ? declared[slot] : undefined;
    const structure =
      slotSpec && typeof slotSpec === 'object'
        ? (slotSpec as { readonly structure?: unknown }).structure
        : undefined;
    return Boolean(
      structure &&
      typeof structure === 'object' &&
      (structure as { readonly kind?: unknown }).kind === 'set'
    );
  };
  const isSetContentRoot = (rootName: string | undefined): boolean => {
    if (!rootName || rootName === 'main') return false;
    const doc = read.value();
    const scanNodes = (nodes: readonly Descendant[]): boolean => {
      for (const n of nodes) {
        if (!isElementNode(n)) continue;
        const cr = (n as { readonly childRoots?: Record<string, unknown> })
          .childRoots;
        if (cr && typeof cr === 'object') {
          for (const [slot, refKey] of Object.entries(cr)) {
            if (refKey === rootName && isSetChildRootSlot(n.type, slot)) {
              return true;
            }
          }
        }
        if (n.children.length > 0 && scanNodes(n.children)) return true;
      }
      return false;
    };
    if (scanNodes(doc.children)) return true;
    if (doc.roots) {
      for (const [rKey, rNodes] of Object.entries(doc.roots)) {
        if (
          Object.hasOwn(doc.roots, rKey) &&
          rKey !== rootName &&
          Array.isArray(rNodes) &&
          scanNodes(rNodes)
        ) {
          return true;
        }
      }
    }
    return false;
  };
  const getCoordinator = () => getEditorHistoryCoordinator(rt.getEditor());
  const replaceClipboardSlice = (slice: unknown): boolean => {
    const ed = rt.getEditor();
    let normalizedSlice = slice;
    if (
      slice &&
      typeof slice === 'object' &&
      Array.isArray((slice as { readonly content?: unknown }).content)
    ) {
      const s = slice as {
        readonly content: readonly Descendant[];
        readonly openEnd?: number;
        readonly openStart?: number;
      };
      if (
        s.content.length === 1 &&
        isElementNode(s.content[0]) &&
        (s.content[0].type === 'paragraph' ||
          s.content[0].type === 'p' ||
          s.content[0].type === 'heading' ||
          /^h[1-6]$/.test(s.content[0].type)) &&
        s.content[0].children.every(
          (c) =>
            isTextNode(c) ||
            (isElementNode(c) && ed.kit.schema.isInline(c.type))
        ) &&
        (s.openStart ?? 0) === 0 &&
        (s.openEnd ?? 0) === 0
      ) {
        normalizedSlice = { ...s, openEnd: 1, openStart: 1 };
      }
    }
    const sel = read.selection();
    if (!sel) {
      const endPt = read.points.end([], scopedRoot);
      if (endPt) {
        const at = {
          anchor: endPt,
          focus: endPt,
          kind: 'text' as const,
          ...(scopedRoot !== undefined ? { root: scopedRoot } : {}),
        };
        return ed.update.slice.replace(normalizedSlice, { at }) !== null;
      }
    }
    return ed.update.slice.replace(normalizedSlice) !== null;
  };

  const domCall =
    <T = any>(
      method: string,
      fallback: T = null as T
    ): ((...args: any[]) => T) =>
    (...args: any[]) =>
      (getDomPort()?.[method]?.(...args) ?? fallback) as T;
  const histCan = (method: 'canRedo' | 'canUndo') => () =>
    rt.isWriteBlocked()
      ? false
      : (getCoordinator()?.[method]() ??
        rt.getHistoryPort()?.[method]() ??
        false);

  const clipboardObj = {
    cut: async (options?: {
      readonly at?: unknown;
      readonly root?: string;
    }): Promise<boolean> => {
      if (rt.isDestroyed() || rt.isWriteBlocked()) return false;
      const defaultRoot =
        typeof options?.root === 'string' &&
        options.root.length > 0 &&
        options.root !== 'main'
          ? options.root
          : scopedRoot;
      const rawAt = options?.at;
      let cutRoot = defaultRoot;
      const rawPaths: Path[] = [];

      const pushKeyEntry = (key: string | number) => {
        const direct = read.nodes.get(key as any, cutRoot);
        if (direct && direct[1].length > 0) {
          rawPaths.push(direct[1].slice());
          return;
        }
        if (cutRoot === undefined) {
          const allRoots = rt.getProjectedRead().roots;
          for (const rootName of Object.keys(allRoots)) {
            if (!Object.hasOwn(allRoots, rootName)) continue;
            const found = read.nodes.get(key as any, rootName);
            if (found && found[1].length > 0) {
              cutRoot = rootName;
              rawPaths.push(found[1].slice());
              return;
            }
          }
        }
      };

      if (rawAt === undefined || rawAt === null) {
        const sel = read.selection();
        if (!sel) return false;
        if (sel.kind === 'node' && sel.paths.length > 0) {
          if (typeof sel.root === 'string' && sel.root !== 'main') {
            cutRoot = sel.root;
          }
          for (const p of sel.paths) {
            if (p.length > 0) rawPaths.push(p.slice());
          }
        } else if (sel.kind === 'text') {
          if (typeof sel.root === 'string' && sel.root !== 'main') {
            cutRoot = sel.root;
          }
          if (sel.anchor.path.length > 0) {
            rawPaths.push([sel.anchor.path[0]]);
          }
        }
      } else if (Array.isArray(rawAt)) {
        for (const item of rawAt) {
          if (
            Array.isArray(item) &&
            item.length > 0 &&
            item.every((n) => typeof n === 'number')
          ) {
            rawPaths.push((item as Path).slice());
          } else if (typeof item === 'string' || typeof item === 'number') {
            pushKeyEntry(item);
          }
        }
      } else if (typeof rawAt === 'string' || typeof rawAt === 'number') {
        pushKeyEntry(rawAt);
      } else if (typeof rawAt === 'object') {
        const rec = rawAt as {
          readonly kind?: unknown;
          readonly paths?: unknown;
          readonly root?: unknown;
        };
        if (typeof rec.root === 'string' && rec.root !== 'main') {
          cutRoot = rec.root;
        }
        if (rec.kind === 'node' && Array.isArray(rec.paths)) {
          for (const p of rec.paths) {
            if (
              Array.isArray(p) &&
              p.length > 0 &&
              p.every((n) => typeof n === 'number')
            ) {
              rawPaths.push((p as Path).slice());
            }
          }
        }
      }

      if (rawPaths.length === 0) return false;
      rawPaths.sort(pathCompare);
      const cutPaths: Path[] = [];
      for (const p of rawPaths) {
        const prev = cutPaths.at(-1);
        if (prev && pathStartsWith(p, prev)) continue;
        cutPaths.push(p);
      }

      const doc = read.value();
      const rootNodes = cutRoot ? read.root(cutRoot) : read.children();
      const content: Descendant[] = [];
      const capturedKeys: string[] = [];
      for (const p of cutPaths) {
        const node = getNodeAt(rootNodes, p);
        if (node) {
          content.push(cloneValue(node));
          const k = read.key(node, cutRoot);
          if (k !== null) capturedKeys.push(String(k));
        }
      }
      if (content.length === 0) return false;

      const collectedRoots: Record<string, readonly Descendant[]> = {};
      const docRoots = doc.roots;
      const collectRootsFromNodes = (nodes: readonly Descendant[]): void => {
        if (!docRoots) return;
        for (const n of nodes) {
          if (!isElementNode(n)) continue;
          const { childRoots } = n as { readonly childRoots?: unknown };
          if (childRoots && typeof childRoots === 'object') {
            for (const rKey of Object.values(
              childRoots as Record<string, unknown>
            )) {
              if (
                typeof rKey === 'string' &&
                isSafeObjectKey(rKey) &&
                Object.hasOwn(docRoots, rKey) &&
                !Object.hasOwn(collectedRoots, rKey)
              ) {
                const clonedRoot = cloneValue(docRoots[rKey]);
                collectedRoots[rKey] = clonedRoot;
                collectRootsFromNodes(clonedRoot);
              }
            }
          }
          if (n.children.length > 0) {
            collectRootsFromNodes(n.children);
          }
        }
      };
      collectRootsFromNodes(content);

      const cutSelection: Selection = {
        kind: 'node',
        paths: cutPaths,
        ...(cutRoot !== undefined ? { root: cutRoot } : {}),
      };
      const baseSlice = {
        content,
        openEnd: 0,
        openStart: 0,
        ...(Object.keys(collectedRoots).length > 0
          ? { roots: collectedRoots }
          : {}),
      };
      const exportedSlice = rt.runWithReadMiddleware(
        'slice.export',
        { selection: cutSelection },
        () => baseSlice
      );

      const captured: Record<string, string> = {};
      clipboardObj.writeSlice(
        {
          setData: (type: string, value: string) => {
            captured[type] = value;
          },
        },
        { slice: exportedSlice }
      );
      const plainText = captured['text/plain'] ?? '';
      const rawHtml = captured['text/html'] ?? '';
      const sliceJson =
        captured[CLIPBOARD_SLICE_MIME] ?? JSON.stringify(exportedSlice);
      const escapedAttr = escapeHtmlAttr(sliceJson).replaceAll("'", '&#39;');
      const fragmentUri = encodeURIComponent(
        JSON.stringify({ slice: exportedSlice, version: 1 })
      );
      const encodedFragment =
        typeof globalThis.btoa === 'function'
          ? globalThis.btoa(fragmentUri)
          : '';
      const escapedFragment = escapeHtmlAttr(encodedFragment).replaceAll(
        "'",
        '&#39;'
      );
      const cutId = `cut_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      const cutHtml = rawHtml.startsWith('<div ')
        ? rawHtml.replace(
            '<div ',
            `<div data-editor-fragment="${escapedFragment}" data-editor-cut="${cutId}" `
          )
        : `<div data-editor-fragment="${escapedFragment}" data-editor-cut="${cutId}" ${CLIPBOARD_SLICE_ATTR}="${escapedAttr}">${rawHtml}</div>`;

      const hostEditable = getDomPort()?.editable?.() as
        | {
            readonly ownerDocument?: {
              readonly defaultView?: {
                readonly Blob?: new (
                  parts: readonly string[],
                  options?: { readonly type?: string }
                ) => unknown;
                readonly ClipboardItem?: new (
                  items: Readonly<Record<string, unknown>>
                ) => unknown;
                readonly navigator?: {
                  readonly clipboard?: {
                    readonly write?: (
                      items: readonly unknown[]
                    ) => Promise<void>;
                    readonly writeText?: (text: string) => Promise<void>;
                  };
                };
              } | null;
            } | null;
          }
        | null
        | undefined;
      const win = hostEditable?.ownerDocument?.defaultView ?? null;
      const clipboardApi = win?.navigator?.clipboard;
      if (
        typeof clipboardApi?.write === 'function' &&
        typeof win?.ClipboardItem === 'function' &&
        typeof win?.Blob === 'function'
      ) {
        try {
          const item = new win.ClipboardItem({
            'text/html': new win.Blob([cutHtml], { type: 'text/html' }),
            'text/plain': new win.Blob([plainText], { type: 'text/plain' }),
          });
          await clipboardApi.write([item]);
        } catch {
          return false;
        }
      } else if (typeof clipboardApi?.writeText === 'function') {
        try {
          await clipboardApi.writeText(plainText);
        } catch {
          return false;
        }
      } else {
        return false;
      }

      if (rt.isDestroyed() || rt.isWriteBlocked()) return false;

      const resolvedPaths: Path[] = [];
      for (const k of capturedKeys) {
        const entry = read.nodes.get(k as any, cutRoot);
        if (entry && entry[1].length > 0) {
          resolvedPaths.push(entry[1].slice());
        }
      }
      const finalPaths = resolvedPaths.length > 0 ? resolvedPaths : cutPaths;
      const commit = rt.tx(
        (t) => {
          t.nodes.remove({
            at: {
              kind: 'node',
              paths: finalPaths,
              ...(cutRoot !== undefined ? { root: cutRoot } : {}),
            },
            ...(cutRoot !== undefined ? { root: cutRoot } : {}),
          });
        },
        { merge: false, origin: 'clipboard:cut' }
      );
      return commit !== null;
    },
    insertData: (dataTransfer?: {
      readonly files?: unknown;
      readonly getData?: (type: string) => string;
      readonly types?: readonly string[];
    }) => {
      if (rt.isWriteBlocked() || !dataTransfer?.getData) return false;
      const edForFollowUps = rt.getEditor();
      const pendingInsertDataFollowUps: Array<{
        readonly followUp: (
          ctx: { readonly editor: Editor; readonly tx: Transaction },
          match: unknown
        ) => unknown;
        readonly match: unknown;
      }> = [];
      for (const rawRule of edForFollowUps.kit.inputRules) {
        const ruleRec = rawRule as unknown as {
          readonly followUp?: (
            ctx: { readonly editor: Editor; readonly tx: Transaction },
            match: unknown
          ) => unknown;
          readonly resolve?: (ctx: {
            readonly data: typeof dataTransfer;
            readonly editor: Editor;
          }) => unknown;
          readonly target?: string;
        };
        if (
          ruleRec?.target === 'insertData' &&
          typeof ruleRec.resolve === 'function' &&
          typeof ruleRec.followUp === 'function'
        ) {
          try {
            const matched = ruleRec.resolve({
              data: dataTransfer,
              editor: edForFollowUps,
            });
            if (matched !== undefined) {
              pendingInsertDataFollowUps.push({
                followUp: ruleRec.followUp,
                match: matched,
              });
            }
          } catch {
            // Ignore failing resolve guards so normal paste still proceeds
          }
        }
      }
      const inserted = rt.runWithCommandMiddleware(
        'insertData',
        dataTransfer,
        () => {
          const pluginSlice = decodePluginTransferFormats(
            rt.getEditor(),
            dataTransfer
          );
          if (pluginSlice) {
            return replaceClipboardSlice(pluginSlice);
          }
          const parsed = clipboardObj.readSlice(dataTransfer);
          if (parsed.kind === 'slice') {
            return replaceClipboardSlice(parsed.slice);
          }
          const ed = rt.getEditor();
          const rawPlainText = dataTransfer.getData?.('text/plain') ?? '';
          if (
            rawPlainText.length > 0 &&
            ed.kit.inputRules.length > 0 &&
            (parsed.kind !== 'html' ||
              isPlainTextClipboardHtml(parsed.html, rawPlainText) ||
              isSimpleLinkOrParagraphClipboardHtml(parsed.html, rawPlainText))
          ) {
            const sel = read.selection();
            const pastePt =
              sel?.kind === 'text'
                ? sel.anchor
                : read.points.end([], scopedRoot);
            const pasteRoot =
              sel?.kind === 'text' ? (sel.root ?? scopedRoot) : scopedRoot;
            if (
              pastePt &&
              runKitInputRules(
                ed,
                read,
                'paste',
                pastePt,
                pasteRoot,
                rawPlainText
              )
            ) {
              return true;
            }
          }
          if (parsed.kind === 'html') {
            const plainText = dataTransfer.getData?.('text/plain') ?? '';
            if (!isPlainTextClipboardHtml(parsed.html, plainText)) {
              const nodes = parseHtmlFallback(parsed.html);
              if (nodes.length > 0) {
                if (
                  replaceClipboardSlice({
                    content: nodes,
                    openEnd: 0,
                    openStart: 0,
                  })
                ) {
                  return true;
                }
                if (
                  read.selection()?.kind === 'node' ||
                  isSetContentRoot(scopedRoot)
                ) {
                  return false;
                }
              }
            }
          }
          if (parsed.kind === 'markdown') {
            const nodes = parseMarkdownPaste(parsed.markdown);
            if (nodes && nodes.length > 0) {
              if (
                replaceClipboardSlice({
                  content: nodes,
                  openEnd: 0,
                  openStart: 0,
                })
              ) {
                return true;
              }
              if (
                read.selection()?.kind === 'node' ||
                isSetContentRoot(scopedRoot)
              ) {
                return false;
              }
            }
          }
          const text =
            parsed.kind === 'text'
              ? parsed.text
              : parsed.kind === 'markdown'
                ? parsed.markdown
                : (dataTransfer.getData?.('text/plain') ?? '');
          if (text && looksLikeMarkdownPaste(text)) {
            const nodes = parseMarkdownPaste(text);
            if (nodes && nodes.length > 0) {
              if (
                replaceClipboardSlice({
                  content: nodes,
                  openEnd: 0,
                  openStart: 0,
                })
              ) {
                return true;
              }
              if (
                read.selection()?.kind === 'node' ||
                isSetContentRoot(scopedRoot)
              ) {
                return false;
              }
            }
          }
          if (text) {
            const sel = read.selection();
            if (sel?.kind === 'node') {
              return false;
            }
            if (sel?.kind !== 'text' && isSetContentRoot(scopedRoot)) {
              return false;
            }
            const activeMarks = read.marks();
            const normalizedText = text.replace(/\r\n?/g, '\n');
            const lines = normalizedText.split('\n');
            const commit = rt.tx((t) => {
              if (sel?.kind === 'text') {
                if (!read.selection.isCollapsed()) {
                  t.slice.delete();
                }
                const cur = t.selection();
                if (cur?.kind === 'text') {
                  const targetRoot = cur.root ?? scopedRoot;
                  if (lines.length === 1) {
                    if (activeMarks !== null) {
                      t.setStoredMarks(activeMarks);
                    }
                    t.text.insert(normalizedText, { root: targetRoot });
                    return;
                  }
                  for (let i = 0; i < lines.length; i += 1) {
                    if (i > 0) {
                      t.break.insert(
                        targetRoot !== undefined
                          ? { root: targetRoot }
                          : undefined
                      );
                    }
                    const line = lines[i];
                    if (line.length > 0) {
                      if (activeMarks !== null) {
                        t.setStoredMarks(activeMarks);
                      }
                      t.text.insert(line, { root: targetRoot });
                    } else if (activeMarks !== null) {
                      t.setStoredMarks(activeMarks);
                    }
                  }
                  return;
                }
              }
              if (isSetContentRoot(scopedRoot)) {
                return;
              }
              t.insertNodes(
                [],
                read.blockCount(scopedRoot),
                lines.map((line) => ({
                  children: [
                    activeMarks
                      ? { ...activeMarks, text: line }
                      : { text: line },
                  ],
                  type: 'paragraph',
                })),
                scopedRoot
              );
            });
            return commit !== null;
          }
          return false;
        }
      );
      if (inserted && pendingInsertDataFollowUps.length > 0) {
        for (const item of pendingInsertDataFollowUps) {
          rt.tx(
            (t) => {
              item.followUp({ editor: edForFollowUps, tx: t }, item.match);
            },
            { merge: false }
          );
        }
      }
      return inserted;
    },
    readSlice: (dataTransfer?: {
      readonly getData?: (type: string) => string;
    }) => {
      if (!dataTransfer?.getData) return { kind: 'empty' as const };
      const rawSlice =
        dataTransfer.getData(CLIPBOARD_SLICE_MIME) ||
        dataTransfer.getData(CLIPBOARD_FRAGMENT_MIME) ||
        dataTransfer.getData('application/x-editor-fragment');
      if (rawSlice) {
        const parsed = decodeClipboardSlicePayload(rawSlice);
        if (parsed) {
          return { kind: 'slice' as const, slice: parsed };
        }
      }
      const html = dataTransfer.getData('text/html');
      if (html) {
        const attrMatch =
          /data-(?:plate-slice|plate-fragment|editor-fragment)=(?:"([^"]*)"|'([^']*)')/.exec(
            html
          );
        const rawAttr = attrMatch?.[1] ?? attrMatch?.[2];
        if (rawAttr) {
          const decoded = rawAttr
            .replaceAll('&quot;', '"')
            .replaceAll('&#39;', "'")
            .replaceAll('&lt;', '<')
            .replaceAll('&gt;', '>')
            .replaceAll('&amp;', '&');
          const parsed = decodeClipboardSlicePayload(decoded);
          if (parsed) {
            return { kind: 'slice' as const, slice: parsed };
          }
        }
        return { html, kind: 'html' as const };
      }
      const markdown = dataTransfer.getData('text/markdown');
      if (markdown) {
        return { kind: 'markdown' as const, markdown };
      }
      const text = dataTransfer.getData('text/plain');
      if (text) {
        return { kind: 'text' as const, text };
      }
      return { kind: 'empty' as const };
    },
    writeSelection: (dataTransfer?: {
      readonly setData?: (type: string, value: string) => void;
    }) => {
      const sel = read.selection();
      const doc = read.value();
      let content: Descendant[] = [];
      let openStart = 0;
      let openEnd = 0;

      if (sel?.kind === 'node' && sel.paths.length > 0) {
        const rootName = typeof sel.root === 'string' ? sel.root : undefined;
        const rootNodes = rootName ? read.root(rootName) : read.children();
        for (const p of sel.paths) {
          const node = getNodeAt(rootNodes, p);
          if (node) content.push(cloneValue(node));
        }
      } else if (sel?.kind === 'text') {
        const rootNodes = sel.root ? read.root(sel.root) : read.children();
        const isCollapsed =
          pathCompare(sel.anchor.path, sel.focus.path) === 0 &&
          sel.anchor.offset === sel.focus.offset;
        if (isCollapsed) {
          const blockIdx = sel.anchor.path[0] ?? 0;
          const block = rootNodes[blockIdx];
          if (block) content = [cloneValue(block)];
        } else {
          const extracted = extractSlice(
            rootNodes,
            sel.anchor,
            sel.focus,
            rt.getEditor().kit.schema
          );
          content = extracted.fragment.map((n) => cloneValue(n));
          ({ openEnd, openStart } = extracted);
        }
      } else {
        content = read.children().map((n) => cloneValue(n));
      }

      const collectedRoots: Record<string, readonly Descendant[]> = {};
      const docRoots = doc.roots;
      const collectRootsFromNodes = (nodes: readonly Descendant[]): void => {
        if (!docRoots) return;
        for (const n of nodes) {
          if (!isElementNode(n)) continue;
          const { childRoots } = n as { readonly childRoots?: unknown };
          if (childRoots && typeof childRoots === 'object') {
            for (const rKey of Object.values(
              childRoots as Record<string, unknown>
            )) {
              if (
                typeof rKey === 'string' &&
                isSafeObjectKey(rKey) &&
                Object.hasOwn(docRoots, rKey) &&
                !Object.hasOwn(collectedRoots, rKey)
              ) {
                const clonedRoot = cloneValue(docRoots[rKey]);
                collectedRoots[rKey] = clonedRoot;
                collectRootsFromNodes(clonedRoot);
              }
            }
          }
          if (n.children.length > 0) {
            collectRootsFromNodes(n.children);
          }
        }
      };
      collectRootsFromNodes(content);

      const baseSlice = {
        content,
        openEnd,
        openStart,
        ...(Object.keys(collectedRoots).length > 0
          ? { roots: collectedRoots }
          : {}),
      };
      const exportedSlice = rt.runWithReadMiddleware(
        'slice.export',
        { selection: sel },
        () => baseSlice
      );
      clipboardObj.writeSlice(dataTransfer, { slice: exportedSlice });
      return exportedSlice;
    },
    writeSlice: (
      dataTransfer?: {
        readonly setData?: (type: string, value: string) => void;
      },
      options?: {
        readonly formats?: Readonly<Record<string, string>>;
        readonly slice?: any;
      }
    ) => {
      if (!dataTransfer?.setData) return;
      const slice = options && 'slice' in options ? options.slice : options;
      if (!slice || typeof slice !== 'object') return;
      const formats = options?.formats;
      const sliceNodes: readonly Descendant[] = Array.isArray(slice.content)
        ? slice.content
        : Array.isArray(slice.fragment)
          ? slice.fragment
          : [];
      const json = JSON.stringify(slice);
      const escapedAttr = json
        .replaceAll('&', '&amp;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;');

      const activeSchema = rt.getEditor().kit.schema;
      const isInlineLike = (node: Descendant): boolean =>
        isTextNode(node) ||
        (isElementNode(node) &&
          (activeSchema.isInline(node.type) ||
            node.type === 'a' ||
            node.type === 'link'));

      const extractInlineText = (node: Descendant): string => {
        if (isTextNode(node)) return node.text;
        if (isElementNode(node)) {
          return node.children.map(extractInlineText).join('');
        }
        return '';
      };

      const ORDERED_LIST_TYPES = new Set([
        'decimal',
        'lower-alpha',
        'lower-roman',
        'numbered',
        'upper-alpha',
        'upper-roman',
      ]);

      const extractNodeText = (nodes: readonly Descendant[]): string => {
        if (nodes.length === 0) return '';
        if (nodes.every(isInlineLike)) {
          return nodes.map(extractInlineText).join('');
        }
        const lines: string[] = [];
        const orderedCounts = new Map<number, number>();
        let inlineBuf = '';
        const flushInline = () => {
          if (inlineBuf.length > 0) {
            lines.push(inlineBuf);
            inlineBuf = '';
          }
        };
        for (const n of nodes) {
          if (isInlineLike(n)) {
            inlineBuf += extractInlineText(n);
            continue;
          }
          flushInline();
          if (!isElementNode(n)) continue;
          const rec = n as Readonly<Record<string, unknown>>;
          const rawListType =
            typeof rec.listType === 'string' && rec.listType.length > 0
              ? rec.listType
              : typeof rec.listStyleType === 'string' &&
                  rec.listStyleType.length > 0
                ? rec.listStyleType
                : undefined;
          const body = extractNodeText(n.children);
          if (rawListType) {
            const rawIndent = rec.indent;
            const indent =
              typeof rawIndent === 'number' && Number.isFinite(rawIndent)
                ? Math.max(0, Math.floor(rawIndent))
                : 1;
            const indentPrefix = '  '.repeat(Math.max(0, indent - 1));
            for (const depth of [...orderedCounts.keys()]) {
              if (depth > indent) orderedCounts.delete(depth);
            }
            let marker: string;
            if (ORDERED_LIST_TYPES.has(rawListType)) {
              const listStart =
                typeof rec.listStart === 'number' &&
                Number.isFinite(rec.listStart)
                  ? Math.floor(rec.listStart)
                  : undefined;
              const nextNum =
                listStart !== undefined && !orderedCounts.has(indent)
                  ? listStart
                  : (orderedCounts.get(indent) ?? 0) + 1;
              orderedCounts.set(indent, nextNum);
              marker = `${nextNum}. `;
            } else if (rawListType === 'task' || rawListType === 'todo') {
              orderedCounts.delete(indent);
              marker = rec.checked === true ? '[x] ' : '[ ] ';
            } else {
              orderedCounts.delete(indent);
              marker = '- ';
            }
            lines.push(`${indentPrefix}${marker}${body}`);
          } else {
            orderedCounts.clear();
            lines.push(body);
          }
        }
        flushInline();
        return lines.join('\n');
      };

      const plainText = formats?.['text/plain'] ?? extractNodeText(sliceNodes);
      const baseHtml =
        formats?.['text/html'] ?? serializeNodesToHtml(sliceNodes);
      const wrappedHtml = `<div ${CLIPBOARD_SLICE_ATTR}="${escapedAttr}">${baseHtml}</div>`;

      dataTransfer.setData(CLIPBOARD_SLICE_MIME, json);
      dataTransfer.setData(CLIPBOARD_FRAGMENT_MIME, json);
      dataTransfer.setData('application/x-editor-fragment', json);
      dataTransfer.setData('text/plain', plainText);
      dataTransfer.setData('text/html', wrappedHtml);
      const ed = rt.getEditor();
      const pluginEncoders: Array<{
        readonly encode: (ctx: Record<string, unknown>) => unknown;
        readonly mimeType: string;
        readonly order: number;
        readonly priority: number;
      }> = [];
      let encOrder = 0;
      const collectEncoders = (raw: unknown) => {
        if (!Array.isArray(raw)) return;
        for (const item of raw) {
          if (!item || typeof item !== 'object') continue;
          const rec = item as {
            readonly encode?: unknown;
            readonly mimeType?: unknown;
            readonly priority?: unknown;
          };
          if (
            typeof rec.encode === 'function' &&
            typeof rec.mimeType === 'string' &&
            rec.mimeType.length > 0
          ) {
            pluginEncoders.push({
              encode: rec.encode as (ctx: Record<string, unknown>) => unknown,
              mimeType: rec.mimeType,
              order: encOrder,
              priority:
                typeof rec.priority === 'number' &&
                Number.isFinite(rec.priority)
                  ? rec.priority
                  : 0,
            });
            encOrder += 1;
          }
        }
      };
      for (const entry of ed.kit.pluginsOrdered) {
        const spec = entry.handle.spec as unknown as Record<string, unknown>;
        collectEncoders(spec.dataTransferFormats);
        collectEncoders(entry.options.dataTransferFormats);
      }
      pluginEncoders.sort(
        (a, b) => b.priority - a.priority || a.order - b.order
      );
      const writtenPluginMimes = new Set<string>();
      for (const enc of pluginEncoders) {
        if (writtenPluginMimes.has(enc.mimeType)) continue;
        try {
          const encoded = enc.encode({ editor: ed, slice });
          if (typeof encoded === 'string' && encoded.length > 0) {
            dataTransfer.setData(enc.mimeType, encoded);
            writtenPluginMimes.add(enc.mimeType);
          }
        } catch {
          // Skip failing plugin transfer encoders.
        }
      }
      if (formats) {
        for (const [mime, value] of Object.entries(formats)) {
          if (
            mime === 'text/html' ||
            mime === 'text/plain' ||
            mime === CLIPBOARD_SLICE_MIME ||
            mime === CLIPBOARD_FRAGMENT_MIME ||
            mime === 'application/x-editor-fragment'
          ) {
            continue;
          }
          dataTransfer.setData(mime, value);
        }
      }
    },
  };

  const domObj: Record<string, unknown> = {
    blur: () => {
      getDomPort()?.blur();
      rt.setFocused(false);
    },
    clipboard: clipboardObj,
    deselect: () => {
      runTx((t) => {
        t.selection.set(null);
      });
    },
    drag: {
      indicate: (...args: any[]) => getDomPort()?.drag?.indicate?.(...args),
      resolveTarget: (...args: any[]) =>
        getDomPort()?.drag?.resolveTarget?.(...args) ?? null,
      start: (...args: any[]) => getDomPort()?.drag?.start?.(...args) ?? null,
    },
    focus: (opts?: Record<string, unknown>) => {
      const host = getDomPort();
      if (host) {
        const ok = host.focus(opts);
        if (ok) rt.setFocused(true);
        return ok;
      }
      rt.setFocused(true);
      return true;
    },
    isFocused: rt.isFocused,
    isReadOnly: rt.isReadOnly,
    redrawBlocks: (keys?: ReadonlyArray<string | number>) => {
      (
        getDomPort() as
          | {
              readonly redrawBlocks?: (
                blockKeys?: ReadonlyArray<string | number>
              ) => void;
            }
          | undefined
      )?.redrawBlocks?.(keys);
    },
    resolvePoint: (domNode: unknown, offset = 0) =>
      getDomPort()?.resolvePoint(domNode, offset) ?? null,
    scrollIntoView: (target?: unknown, opts?: Record<string, unknown>) =>
      getDomPort()?.scrollIntoView(target, opts) ?? (() => {}),
    select: (target: unknown) => {
      if (rt.isWriteBlocked()) return;
      const host = getDomPort();
      if (host) host.select(target);
      else if (
        target === null ||
        (typeof target === 'object' && target !== null && 'kind' in target)
      ) {
        rt.tx((t) => t.setSelection(target as Selection | null));
      }
    },
  };
  for (const m of DOM_NULL_METHODS) domObj[m] = domCall(m);
  domObj.isComposing = domCall('isComposing', false);
  domObj.reveal = (target?: unknown, opts?: Record<string, unknown>) => {
    const ed = rt.getEditor();
    let revealedByContrib = false;
    const seenHandlers = new Set<unknown>();
    const runContribList = (list: unknown) => {
      if (!Array.isArray(list)) return;
      for (const item of list) {
        let fn: ((viewEditor: Editor, t: unknown) => unknown) | null = null;
        if (typeof item === 'function') {
          fn = item as (viewEditor: Editor, t: unknown) => unknown;
        } else if (
          item &&
          typeof item === 'object' &&
          (item as { readonly point?: { readonly id?: unknown } }).point?.id ===
            'dom.revealTarget' &&
          typeof (item as { readonly value?: unknown }).value === 'function'
        ) {
          fn = (
            item as {
              readonly value: (viewEditor: Editor, t: unknown) => unknown;
            }
          ).value;
        }
        if (!fn || seenHandlers.has(fn)) continue;
        seenHandlers.add(fn);
        try {
          if (fn(ed, target) === true) revealedByContrib = true;
        } catch {
          // isolate plugin reveal errors
        }
      }
    };
    for (const entry of ed.kit.pluginsOrdered) {
      runContribList(entry.handle.spec.contributions);
      const inst = ed.plugin(entry.handle) as {
        readonly contributions?: unknown;
      };
      runContribList(inst.contributions);
    }
    const domRevealed =
      (
        getDomPort() as
          | {
              readonly reveal?: (
                t?: unknown,
                o?: Record<string, unknown>
              ) => unknown;
            }
          | undefined
      )?.reveal?.(target, opts) ?? false;
    return Boolean(domRevealed || revealedByContrib);
  };

  const parseHtml = (html: unknown) =>
    parseHtmlFallback(typeof html === 'string' ? html : '');
  const htmlOk = <T, E extends Record<string, unknown> = Record<string, never>>(
    data: T,
    extra?: E
  ) => ({ data, diagnostics: [], ok: true as const, ...extra });
  const transferCopy = (dataTransfer?: {
    setData?: (type: string, value: string) => void;
  }) => {
    dataTransfer?.setData?.('text/plain', read.text.string());
    dataTransfer?.setData?.('text/html', serializeNodesToHtml(read.children()));
  };
  const transferInsertData = (dataTransfer?: {
    getData?: (type: string) => string;
  }) => {
    clipboardObj.insertData(dataTransfer);
  };

  const editorApi = {
    deleteText: (...args: [any?, any?, any?, any?]) =>
      runTextDelete(rt, read, runSemanticTx, ...args),
    dom: domObj as unknown as EditorApi['dom'],
    history: {
      canRedo: histCan('canRedo'),
      canUndo: histCan('canUndo'),
      clear: () => {
        if (!rt.isWriteBlocked()) rt.getHistoryPort()?.clear();
      },
      hasRedo: histCan('canRedo'),
      hasUndo: histCan('canUndo'),
      pending: () =>
        getCoordinator()?.pending?.() ??
        rt.getHistoryPort()?.pending?.() ??
        null,
      record: (
        effect: unknown,
        value: unknown,
        opts?: Readonly<Record<string, unknown>>
      ): HistoryRecordResult =>
        rt.isWriteBlocked()
          ? { status: 'skipped' }
          : (rt.getHistoryPort()?.record?.(effect, value, opts) ?? {
              status: 'skipped',
            }),
      redo: (opts?: Readonly<Record<string, unknown>>): HistoryResult => {
        if (rt.isWriteBlocked()) {
          return {
            reason: rt.isDestroyed() ? 'destroyed' : 'read-only',
            status: 'blocked',
          };
        }
        const coord = getCoordinator();
        if (coord && opts === undefined) {
          return coord.redo() as HistoryResult;
        }
        const port = rt.getHistoryPort();
        if (!port) return { status: 'empty' };
        if (port.redoResult) return port.redoResult(opts);
        return port.redo() ? { status: 'applied' } : { status: 'empty' };
      },
      register: <T = any>(
        effect: unknown,
        opts: HistoryEffectRegistration<T>
      ) =>
        rt.isWriteBlocked()
          ? () => {}
          : (rt.getHistoryPort()?.register?.(effect, opts) ?? (() => {})),
      revert: (
        target: unknown,
        opts?: Readonly<Record<string, unknown>>
      ): HistoryResult =>
        rt.isWriteBlocked()
          ? {
              reason: rt.isDestroyed() ? 'destroyed' : 'read-only',
              status: 'blocked',
            }
          : (rt.getHistoryPort()?.revert?.(target, opts) ?? {
              status: 'empty',
            }),
      undo: (opts?: Readonly<Record<string, unknown>>): HistoryResult => {
        if (rt.isWriteBlocked()) {
          return {
            reason: rt.isDestroyed() ? 'destroyed' : 'read-only',
            status: 'blocked',
          };
        }
        const coord = getCoordinator();
        if (coord && opts === undefined) {
          return coord.undo() as HistoryResult;
        }
        const port = rt.getHistoryPort();
        if (!port) return { status: 'empty' };
        if (port.undoResult) return port.undoResult(opts);
        return port.undo() ? { status: 'applied' } : { status: 'empty' };
      },
    },
    html: {
      parse: (html = '') => {
        const document = { children: parseHtml(html) };
        return htmlOk(document, { document });
      },
      parseDocument: (html = '') => {
        const document = { children: parseHtml(html) };
        return htmlOk(document, { document });
      },
      parseSlice: (html = '') => {
        const slice = { content: parseHtml(html), openEnd: 0, openStart: 0 };
        return htmlOk(slice, { slice });
      },
      serialize: (
        input?: DocumentValue | readonly Descendant[] | Record<string, unknown>
      ) => {
        const rec =
          input && typeof input === 'object' && !Array.isArray(input)
            ? (input as Record<string, unknown>)
            : null;
        const nodes: readonly Descendant[] = Array.isArray(input)
          ? input
          : Array.isArray(rec?.children)
            ? rec.children
            : Array.isArray(rec?.nodes)
              ? rec.nodes
              : typeof rec?.root === 'string' && rec.root.length > 0
                ? read.root(rec.root)
                : read.children();
        return htmlOk(serializeNodesToHtml(nodes));
      },
    },
    insertNodes: (
      path: Path,
      index: number,
      nodes: readonly Descendant[],
      root?: string
    ) => runTx((t) => t.insertNodes(path, index, nodes, root ?? scopedRoot)),
    insertText: (...args: [any, any?, any?, any?]) =>
      runTextInsert(rt, read, runSemanticTx, ...args),
    react: {
      settleInput: () => {},
    },
    removeNodes: (path: Path, index: number, count: number, root?: string) =>
      count <= 0
        ? null
        : runTx((t) => t.removeNodes(path, index, count, root ?? scopedRoot)),
    setNodes: (
      path: Path,
      props: Readonly<Record<string, unknown>>,
      root?: string
    ) => runTx((t) => t.setNodeProps(path, props, root ?? scopedRoot)),
    setSelection: (selection: Selection | null) =>
      runTx((t) => t.setSelection(selection)),
    transfer: {
      check: (
        input?: unknown,
        options?: { readonly intent?: 'copy' | 'move' }
      ) => read.transfer.check(input, options),
      copy: transferCopy,
      cut: (dataTransfer?: {
        setData?: (type: string, value: string) => void;
      }) => {
        transferCopy(dataTransfer);
        if (rt.isWriteBlocked()) return;
        const sel = read.selection();
        if (sel?.kind === 'text' && !read.selection.isCollapsed()) {
          const ep = getOrderedSelectionEndpointsFromView(
            rt.getProjectedRead()
          );
          if (ep && pathCompare(ep.start.path, ep.end.path) === 0) {
            rt.tx((t) => {
              t.deleteText(
                ep.start.path,
                ep.start.offset,
                ep.end.offset - ep.start.offset,
                ep.root
              );
              t.setSelection({
                anchor: ep.start,
                focus: ep.start,
                kind: 'text',
                ...(ep.root !== undefined ? { root: ep.root } : {}),
              });
            });
          }
        }
      },
      insertData: transferInsertData,
      move: (input?: unknown) => {
        const plan = evaluateTransferPlan(rt, read, input, 'move');
        if (!plan.admitted) {
          return { reason: plan.reason, status: 'refused' as const };
        }
        if (plan.sideDrop) {
          const { side, targetEntry } = plan.sideDrop;
          const [targetNode, targetPath] = targetEntry;
          const targetCopy = cloneValue(targetNode);
          const sourceCopies = plan.sourceEntries.map(([node]) =>
            cloneValue(node)
          );
          const colA: ElementNode =
            side === 'start'
              ? { children: sourceCopies, type: 'column', width: 50 }
              : { children: [targetCopy], type: 'column', width: 50 };
          const colB: ElementNode =
            side === 'start'
              ? { children: [targetCopy], type: 'column', width: 50 }
              : { children: sourceCopies, type: 'column', width: 50 };
          const columnGroupNode: ElementNode = {
            children: [colA, colB],
            type: 'columnGroup',
          };
          const sourcePathsReverse = plan.sourceEntries
            .map(([, p]) => p.slice())
            .sort((a, b) => pathCompare(b, a));
          const commit = rt.tx(
            (t) => {
              const adjustedTarget = targetPath.slice();
              const sameRoot = plan.fromRoot === plan.targetRoot;
              for (const srcPath of sourcePathsReverse) {
                if (
                  sameRoot &&
                  srcPath.length <= adjustedTarget.length &&
                  pathCompare(
                    srcPath.slice(0, -1),
                    adjustedTarget.slice(0, srcPath.length - 1)
                  ) === 0 &&
                  (srcPath.at(-1) ?? 0) < adjustedTarget[srcPath.length - 1]
                ) {
                  adjustedTarget[srcPath.length - 1] -= 1;
                }
                t.removeNodes(
                  srcPath.slice(0, -1),
                  srcPath.at(-1) ?? 0,
                  1,
                  plan.fromRoot
                );
              }
              const destParent = adjustedTarget.slice(0, -1);
              const destIdx = adjustedTarget.at(-1) ?? 0;
              t.removeNodes(destParent, destIdx, 1, plan.targetRoot);
              t.insertNodes(
                destParent,
                destIdx,
                [columnGroupNode],
                plan.targetRoot
              );
              const movedColIdx = side === 'start' ? 0 : 1;
              const pt = t.points.start(
                [...destParent, destIdx, movedColIdx, 0],
                plan.targetRoot
              );
              if (pt) {
                t.setSelection({
                  anchor: pt,
                  focus: pt,
                  kind: 'text',
                  ...(plan.targetRoot !== undefined
                    ? { root: plan.targetRoot }
                    : {}),
                });
              }
            },
            { merge: false, origin: 'transfer:move' }
          );
          if (!commit) {
            return { reason: 'policy', status: 'refused' as const };
          }
          return { at: read.selection(), status: 'moved' as const };
        }
        if (plan.moves.length === 0) {
          return { reason: 'no-op', status: 'refused' as const };
        }
        const commit = rt.tx(
          (t) => {
            for (const step of plan.moves) {
              t.moveNode(step.from, step.to, plan.fromRoot, plan.targetRoot);
            }
          },
          { merge: false, origin: 'transfer:move' }
        );
        if (!commit) {
          return { reason: 'policy', status: 'refused' as const };
        }
        return { at: read.selection(), status: 'moved' as const };
      },
      paste: transferInsertData,
    },
  } as unknown as EditorApi;

  for (const [prop, keys] of [
    ['localSync', ['localSync', 'local-sync']],
    ['markdown', ['markdown']],
    ['sync', ['sync', 'sync-react']],
  ] as const) {
    let override: Record<string, unknown> | undefined;
    Object.defineProperty(editorApi, prop, {
      configurable: true,
      enumerable: true,
      get: () => override ?? rt.resolveInstalledPluginApi(keys),
      set: (value: Record<string, unknown> | undefined) => {
        if (!rt.isWriteBlocked()) override = value;
      },
    });
  }

  return new Proxy(editorApi as unknown as Record<PropertyKey, unknown>, {
    get(target, prop, receiver) {
      if (prop in target) {
        return Reflect.get(target, prop, receiver);
      }
      if (typeof prop === 'string' && prop !== 'then' && prop !== 'toJSON') {
        return rt.resolveInstalledPluginApi([prop]);
      }
      return undefined;
    },
    has(target, prop) {
      if (prop in target) return true;
      if (typeof prop === 'string' && prop !== 'then' && prop !== 'toJSON') {
        return rt.resolveInstalledPluginApi([prop]) !== undefined;
      }
      return false;
    },
  }) as unknown as EditorApi;
}

export function createRootScope(
  rt: {
    readonly api: EditorApi;
    readonly read: EditorRead;
    readonly scopedRoot?: string;
    readonly tx: (
      fn: (t: Transaction) => void,
      meta?: CommitMeta
    ) => Commit | null;
  },
  name?: string
): RootScope {
  const targetRoot = name ?? rt.scopedRoot ?? 'main';
  const effectiveRoot = targetRoot === 'main' ? undefined : targetRoot;
  return {
    api: rt.api,
    children: () =>
      effectiveRoot === undefined
        ? rt.read.children()
        : (rt.read.root(effectiveRoot) ?? EMPTY_CHILDREN),
    name: targetRoot,
    node: (path) => rt.read.node(path, effectiveRoot),
    read: rt.read,
    tx: (fn, meta) =>
      rt.tx((t) => {
        const scoped: Record<string, unknown> = {
          moveNode: (from: Path, to: Path) =>
            t.moveNode(from, to, effectiveRoot, effectiveRoot),
          splitNode: (
            p: Path,
            pos: number,
            props?: Readonly<Record<string, unknown>>
          ) => t.splitNode(p, pos, props, effectiveRoot),
        };
        for (const m of ROOT_TX_METHODS) {
          scoped[m] = (...args: unknown[]) =>
            (t as unknown as Record<string, (...a: unknown[]) => unknown>)[m](
              ...args,
              effectiveRoot
            );
        }
        fn(scoped as unknown as RootTransaction);
      }, meta),
  };
}
