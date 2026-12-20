import { cloneValue, pathCompare, pathStartsWith } from './clone';
import {
  type EditorSurfaceRuntime,
  EMPTY_CHILDREN,
  EDITOR_INTERNALS,
  resultSessions,
} from './commit-pipeline';
import {
  getEditorHistoryCoordinator,
  reconfigureEditorPlugins,
} from './editor';
import { getTransferFormats } from './editor-plugins';
import {
  evaluateTransferPlan,
  getOrderedSelectionEndpointsFromView,
} from './editor-read';
import type {
  Editor,
  EditorApi,
  EditorRead,
  EditorUpdateHelper,
  UpdateContext,
  EditorUpdateResult,
  RootScope,
  RootTransaction,
} from './editor-types';
import {
  decodeHtmlEntities,
  escapeHtmlAttr,
  escapeHtmlText,
  renderNodeToHtml,
  sanitizeTag,
  VOID_TAGS,
  isUnsafeCssValue,
  sanitizeUrl,
  URL_ATTRS,
} from './html';
import { compileHtmlToNodes, type HtmlCodecDescriptor } from './html-parse';
import {
  armRevert,
  dispatchInput,
  inputSteps,
  revertInput,
  inputContext,
} from './input-rules';
import { isNumber, isString, isFunction, isObj } from './plugin-utils';
import { DOMHostPort, HtmlCodecPort } from './ports';
import { resolveSelectionRoot } from './selection-root';
import { mapPoint } from './step-mapping';
import { getNodeAtDoc } from './steps';
import {
  dedupeNodeSelectionPaths,
  visitAllRootRefs,
  type Transaction,
} from './transaction';
import {
  CLIPBOARD_SLICE_MIME,
  CLIPBOARD_FRAGMENT_MIME,
  readFragmentData,
  parseFragment,
  embeddedFragment,
  editorHtmlTransfers,
  encodeEditorFragment,
  reportTransferError,
} from './transfer-formats';
import { ContentSlice } from './tree-api';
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
import { decideInterchangeUrl } from './url-policy';

// oxlint-disable-next-line plate/no-branded-value -- legacy clipboard HTML attribute wire format compatibility; expires 2027-03-15; approved zbeyens
const CLIPBOARD_SLICE_ATTR = 'data-plate-slice';

const toMetaTags = (tags?: string | readonly string[]): readonly string[] =>
  tags === undefined ? [] : isString(tags) ? [tags] : tags;

const SAFE_ATTR_KEY_RE = /^[a-zA-Z_][a-zA-Z0-9_:-]*$/;
const STANDARD_MARK_TAGS: ReadonlyArray<readonly [string, string]> = [
  ['bold', 'strong'],
  ['italic', 'em'],
  ['underline', 'u'],
  ['strikethrough', 's'],
  ['code', 'code'],
  ['kbd', 'kbd'],
  ['subscript', 'sub'],
  ['superscript', 'sup'],
  ['highlight', 'mark'],
];

const formatEncodedAttrs = (encoded: Record<string, unknown>): string => {
  let out = '';
  const attrs = encoded.attributes ?? encoded.attrs;
  if (isObj(attrs) && !Array.isArray(attrs)) {
    for (const [k, v] of Object.entries(attrs)) {
      if (
        v === undefined ||
        v === null ||
        v === false ||
        !SAFE_ATTR_KEY_RE.test(k) ||
        /^on|^(?:srcdoc|data-authored|data-editor|data-slate-.*)$/i.test(k)
      ) {
        continue;
      }
      const strVal =
        v === true
          ? ''
          : isString(v) || isNumber(v) || typeof v === 'bigint'
            ? String(v)
            : '';
      if (URL_ATTRS.has(k.toLowerCase()) && !sanitizeUrl(strVal)) continue;
      if (k.toLowerCase() === 'style' && isUnsafeCssValue(strVal)) continue;
      out += ` ${k}="${escapeHtmlAttr(strVal)}"`;
    }
  }
  if (isString(encoded.className) && encoded.className.length > 0) {
    out += ` class="${escapeHtmlAttr(encoded.className)}"`;
  }
  if (isObj(encoded.style) && !Array.isArray(encoded.style)) {
    const parts: string[] = [];
    for (const [k, v] of Object.entries(encoded.style)) {
      if (!isString(v) && !isNumber(v)) continue;
      const cssProp = k
        .replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)
        .toLowerCase();
      if (isUnsafeCssValue(String(v))) continue;
      parts.push(`${cssProp}: ${String(v)}`);
    }
    if (parts.length > 0) {
      out += ` style="${escapeHtmlAttr(parts.join('; '))}"`;
    }
  }
  return out;
};

/** Try registered clipboard decoders in priority order and return the first accepted content slice. */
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

  const formats = getTransferFormats(editor);
  if (!formats.length) return null;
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

  for (const { format, context } of formats) {
    if (!format.decode) continue;
    try {
      const data = snapshot.getData(format.mimeType);
      if (!data) continue;
      const ctx = {
        ...context,
        data,
        report: () => {},
        snapshot,
        state: editor.read,
      };
      if (format.accept && !format.accept(ctx)) continue;
      const decoded = format.decode(ctx);
      if (decoded == null) continue;
      if (!ContentSlice.isContentSlice(decoded)) {
        throw new TypeError(`Expected a content slice from ${format.mimeType}`);
      }
      return ContentSlice.fromJSON(decoded);
    } catch (error) {
      (onError ?? reportTransferError)(error);
    }
  }
  return null;
}

function clipboardHtmlFragment(html: string) {
  const fragMatch = /<!--StartFragment-->([\s\S]*?)<!--EndFragment-->/i.exec(
    html
  );
  const candidate = fragMatch ? fragMatch[1] : html;
  return candidate
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!doctype[^>]*>/gi, '')
    .replace(/<meta\b[^>]*>/gi, '')
    .replace(/<\/?(?:html|head|body)\s*>/gi, '');
}

const isPlainTextClipboardHtml = (html: string, text: string): boolean => {
  if (!text) return false;
  if (html === text) return true;
  if (!/<[a-z!/]/i.test(html)) return true;
  const stripped = clipboardHtmlFragment(html);
  if (/<[a-z!/]/i.test(stripped)) return false;
  return (
    decodeHtmlEntities(stripped).replace(/\r\n?/g, '\n') ===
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
    isObj(opts) &&
    'at' in opts &&
    (opts as { at?: unknown }).at !== undefined
  ) {
    const rec = opts;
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
  overrideText?: string,
  tx?: Transaction
): boolean {
  const rules = editor.kit.inputRules;
  if (rules.length === 0 || ACTIVE_INPUT_RULE_EDITORS.has(editor)) return false;
  if (isPointInsidePlainTextBlock(editor, read, point, root)) return false;
  let textToMatch: string;
  if (trigger === 'paste') {
    if (!isString(overrideText) || overrideText.length === 0) {
      return false;
    }
    textToMatch = overrideText;
  } else {
    const leaf = tx
      ? getNodeAtDoc(tx.getValue(), point.path, root)
      : read.node(point.path, root);
    if (!leaf || !isTextNode(leaf) || leaf.code || leaf.kbd) return false;
    textToMatch = leaf.text.slice(0, point.offset);
  }
  ACTIVE_INPUT_RULE_EDITORS.add(editor);
  try {
    let inlineContext: ReturnType<typeof inputContext> | undefined;
    for (const rule of rules) {
      if (!rule || !(rule.match instanceof RegExp) || !isFunction(rule.run)) {
        continue;
      }
      const ruleTrigger = (rule as { readonly on?: string }).on ?? 'insert';
      const matchesTrigger =
        trigger === 'paste'
          ? ruleTrigger === 'paste'
          : ruleTrigger === 'insert' || ruleTrigger === 'type';
      if (!matchesTrigger) continue;
      const ctx =
        tx && rule.inline
          ? (inlineContext ??= inputContext(editor, tx, ''))
          : undefined;
      const match = (ctx?.getBlockStartText() ?? textToMatch).match(rule.match);
      if (match) {
        const n = tx?.steps.length;
        if (
          rule.run(editor, match, root ? { ...point, root } : point, ctx) ||
          (tx && tx.steps.length !== n)
        ) {
          return true;
        }
      }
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
  const withoutBoilerplate = clipboardHtmlFragment(html);
  const hrefMatch = /<a\b[^>]*\bhref=(?:"([^"]*)"|'([^']*)')[^>]*>/i.exec(
    withoutBoilerplate
  );
  const href = hrefMatch
    ? decodeHtmlEntities(hrefMatch[1] ?? hrefMatch[2] ?? '').trim()
    : null;
  const stripped = withoutBoilerplate
    .replace(/<\/?(?:p|div|span)\b[^>]*>/gi, '')
    .replace(/<\/?a\b[^>]*>/gi, '');
  if (/<[a-z!/]/i.test(stripped)) return false;
  const decoded = decodeHtmlEntities(stripped).replace(/\r\n?/g, '\n').trim();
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
  const isStringForm = isString(pathOrText);
  const commit = exec(() =>
    rt.runWithCommandMiddleware(
      'insertText',
      isStringForm
        ? typeof offsetOrOpts === 'object' && offsetOrOpts?.at !== undefined
          ? { options: offsetOrOpts, text: pathOrText }
          : pathOrText
        : {
            options: {
              at: { offset: offsetOrOpts, path: pathOrText, root: targetRoot },
            },
            text,
          },
      (resolvedInput) =>
        exec((t) => {
          const resolvedText =
            typeof resolvedInput === 'object' &&
            resolvedInput &&
            'text' in resolvedInput
              ? resolvedInput.text
              : resolvedInput;
          if (!isStringForm) {
            t.text.insert(
              pathOrText,
              offsetOrOpts,
              isString(resolvedText) ? resolvedText : text,
              targetRoot
            );
            return;
          }
          const nextOpts = resolveAtOpts(rt, read, offsetOrOpts, targetRoot);
          if (nextOpts === BLOCKED_AT) return;
          const input = isString(resolvedText) ? resolvedText : pathOrText;
          const ed = rt.getEditor();
          if (!ed.kit.inputRules.length || ACTIVE_INPUT_RULE_EDITORS.has(ed)) {
            t.text.insert(input, nextOpts, text, targetRoot);
            return;
          }
          const at =
            isObj(nextOpts) && 'at' in nextOpts ? nextOpts.at : undefined;
          const first = t.steps.length === 0;
          dispatchInput(
            rt,
            t,
            'insertText',
            input,
            (replacement) => {
              t.text.insert(
                isString(replacement) ? replacement : input,
                replacement !== undefined ? undefined : nextOpts,
                text,
                targetRoot
              );
              const sel = t.selection();
              if (
                sel?.kind !== 'text' ||
                at !== undefined ||
                replacement !== undefined
              ) {
                return;
              }
              const start = t.steps.length;
              if (
                runKitInputRules(
                  ed,
                  read,
                  'insert',
                  sel.focus,
                  sel.root ?? resolveSelectionRoot(sel) ?? targetRoot,
                  undefined,
                  t
                ) &&
                first
              ) {
                armRevert(rt, t, start);
              }
            },
            undefined,
            at
          );
        })
    )
  );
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
    fn: (t: Transaction, context: UpdateContext) => unknown,
    extra?: CommitMeta
  ): unknown => {
    let result: unknown;
    let callbacks: Array<(commit: Commit) => void> | undefined;
    const run = rt.isWriteBlocked() && rt.canAnnotate?.() ? rt.tx : runScoped;
    const commit = run((t) => {
      result = fn(t, {
        afterCommit: (callback) => {
          (callbacks ??= []).push(callback);
        },
      });
    }, extra);
    if (commit && callbacks) for (const callback of callbacks) callback(commit);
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
    if (isString(cmd)) {
      let handled = false;
      rt.getEditor().tx((tx) => {
        handled = tx.command(cmd, input);
      }, SEMANTIC_COMMAND_META);
      return rt.getLastRefusal?.() === undefined ? handled : undefined;
    }
    if (isFunction(cmd)) {
      return (cmd as (editor: Editor, input?: unknown) => unknown)(
        rt.getEditor(),
        input
      );
    }
    const spec = isObj(cmd)
      ? (cmd as { readonly spec?: { readonly build?: unknown } }).spec
      : undefined;
    if (!isFunction(spec?.build)) return false;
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

  type NodeOptions = {
    readonly at?: unknown;
    readonly root?: string;
    readonly type?: unknown;
    readonly split?: unknown;
  };
  const resolveType = (type: unknown) => {
    if (!isObj(type) || !('key' in type) || !isString(type.key)) {
      return type;
    }
    return (
      rt.getEditor().kit.pluginsByKey.get(type.key)?.elementType ?? type.key
    );
  };
  const rootOptions = <T extends { readonly root?: string } | undefined>(
    opts: T
  ) => {
    const root = opts?.root ?? scopedRoot;
    return root === undefined ? opts : { ...opts, root };
  };
  const lowerOptions = (opts?: NodeOptions) => {
    const split = opts?.split;
    return {
      ...opts,
      ...(scopedRoot && !opts?.root ? { root: scopedRoot } : {}),
      ...(opts?.type !== undefined ? { type: resolveType(opts.type) } : {}),
      ...(isObj(split) && 'type' in split
        ? { split: { ...split, type: resolveType(split.type) } }
        : {}),
    };
  };
  const runNodeCommand = (
    command: string,
    input: {
      nodes?: Descendant | readonly Descendant[];
      props?: Readonly<Record<string, unknown>>;
      options: NodeOptions;
    }
  ) =>
    runSemantic((t) =>
      rt.runWithCommandMiddleware(command, input, (resolved) => {
        const next = resolved as typeof input;
        if (next.nodes) t.nodes.insert(next.nodes, next.options);
        else if (next.props) t.nodes.set(next.props, next.options);
        else t.nodes.remove(next.options);
      })
    );
  const updateHelper = Object.assign(
    ((
      fnOrOptions:
        | ((tx: Transaction, context: UpdateContext) => unknown)
        | CommitMeta,
      maybeFn?: (tx: Transaction, context: UpdateContext) => unknown
    ): unknown => {
      if (isFunction(fnOrOptions)) return runUpdate(fnOrOptions);
      if (isFunction(maybeFn)) return runUpdate(maybeFn, fnOrOptions);
      return createEditorUpdate(rt, read, mergeMeta(fnOrOptions));
    }) as EditorUpdateHelper,
    {
      blocks: {
        duplicate: (...args: Parameters<Transaction['blocks']['duplicate']>) =>
          runUpdate((t) => t.blocks.duplicate(...args)),
        insert: (...args: Parameters<Transaction['blocks']['insert']>) =>
          runUpdate((t) => t.blocks.insert(...args)),
        reset: (...args: Parameters<Transaction['blocks']['reset']>) =>
          runUpdate((t) => t.blocks.reset(...args)),
        set: (...args: Parameters<Transaction['blocks']['set']>) =>
          runUpdate((t) => t.blocks.set(...args)),
      },
      break: {
        insert: (opts?: Record<string, unknown>) =>
          rt.isWriteBlocked()
            ? null
            : runSemantic((t) => {
                rt.runWithCommandMiddleware('insertBreak', opts, (resolved) =>
                  dispatchInput(rt, t, 'insertBreak', '', () =>
                    t.break.insert(resolved)
                  )
                );
              }),
      },
      command: executeCommand,
      dom: {
        autoScroll: (fn: (tx: Transaction) => unknown) => {
          const result = runUpdate(fn);
          rt.getEditor().api.dom.scrollIntoView();
          return result;
        },
      },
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
          opts?: NodeOptions
        ) =>
          runNodeCommand('insertNodes', { nodes, options: lowerOptions(opts) }),
        merge: (opts?: { readonly at?: any; readonly root?: string }) =>
          runSemantic((t) => {
            t.nodes.merge(rootOptions(opts));
          }),
        move: (opts: {
          readonly at?: any;
          readonly root?: string;
          readonly to: any;
        }) =>
          runSemantic((t) => {
            t.nodes.move(rootOptions(opts));
          }),
        remove: (opts?: NodeOptions) =>
          runNodeCommand('removeNodes', { options: lowerOptions(opts) }),
        set: (props: Readonly<Record<string, unknown>>, opts?: NodeOptions) =>
          runNodeCommand('setNodes', { props, options: lowerOptions(opts) }),
        split: (opts?: {
          readonly always?: boolean;
          readonly at?: any;
          readonly position?: number;
          readonly root?: string;
        }) =>
          runSemantic((t) => {
            t.nodes.split(rootOptions(opts));
          }),
        unset: (
          keys: string | readonly string[],
          opts?: { readonly at?: any; readonly root?: string }
        ) =>
          runSemantic((t) => {
            t.nodes.unset(keys, rootOptions(opts));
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
        const fn = isFunction(fnOrOptions) ? fnOrOptions : maybeFn;
        const extra = isFunction(fnOrOptions) ? undefined : fnOrOptions;
        const session = rt.getSession();
        const nested = resultSessions.has(session);
        resultSessions.add(session);
        let commit: Commit | null = null;
        try {
          if (fn) {
            commit = runScoped((t) => {
              out = fn(t);
            }, extra);
          }
        } finally {
          if (!nested) resultSessions.delete(session);
        }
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
            rt.runWithCommandMiddleware('moveSelection', opts, (resolved) =>
              t.selection.move(resolved)
            );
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
            : runSemantic((t) => {
                if (revertInput(rt, t)) return;
                rt.runWithCommandMiddleware(
                  'delete',
                  { ...opts, direction: 'backward' },
                  () => t.text.deleteBackward(opts)
                );
              }),
        deleteForward: (opts?: Record<string, unknown>) =>
          rt.isWriteBlocked()
            ? null
            : runSemantic(() =>
                rt.runWithCommandMiddleware(
                  'delete',
                  { ...opts, direction: 'forward' },
                  () =>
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
      if (isString(prop) && prop !== 'then' && prop !== 'toJSON') {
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
  'editable findEventRange resolveDOMNode resolveDOMPoint resolveDOMRange resolveEventRange resolveNode resolveRange resolveRangeRect resolveWindow visibleRect root scroll toDOMNode toDOMRange toEditorRange toNode toPath'.split(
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
    const port = getPort<any>(HtmlCodecPort);
    if (port) return port.serialize(nodes);
    const { kit } = rt.getEditor();
    const htmlCodecs = kit.codecs.get('html');

    const encodeProperties = (
      node: Descendant,
      apply: (key: string, encoded: unknown) => void
    ) => {
      if (!htmlCodecs) return;
      const source = isTextNode(node)
        ? { leaf: node, marks: node }
        : { element: node, node };
      for (const [key, raw] of htmlCodecs) {
        const codec = raw as HtmlCodecDescriptor;
        if (!codec?.__isMark || !isFunction(codec.encode)) continue;
        const prop = codec.__key ?? key;
        const value = node[prop];
        if (value == null || value === false) continue;
        try {
          apply(prop, codec.encode({ ...source, preserve: () => {}, value }));
        } catch {
          // A failing property encoder leaves the default rendering intact.
        }
      }
    };
    const serializeLeaf = (
      leaf: Descendant & { readonly text: string }
    ): string => {
      let inner = escapeHtmlText(leaf.text);
      const handledMarks = new Set<string>();
      encodeProperties(leaf, (key, encoded) => {
        if (isString(encoded)) inner = encoded;
        else if (isObj(encoded)) {
          const tag = sanitizeTag(
            isString(encoded.tag) ? encoded.tag : '',
            'span'
          );
          inner = `<${tag}${formatEncodedAttrs(encoded)}>${inner}</${tag}>`;
        } else return;
        handledMarks.add(key);
      });
      for (const [markKey, tag] of STANDARD_MARK_TAGS) {
        if (
          !handledMarks.has(markKey) &&
          (leaf as Record<string, unknown>)[markKey]
        ) {
          inner = `<${tag}>${inner}</${tag}>`;
          handledMarks.add(markKey);
        }
      }
      if (
        !handledMarks.has('script') &&
        (leaf.script === 'sub' || leaf.script === 'sup')
      ) {
        const tag = leaf.script === 'sub' ? 'sub' : 'sup';
        inner = `<${tag}>${inner}</${tag}>`;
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
          isString(val) &&
          val.length > 0 &&
          !isUnsafeCssValue(val)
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
      encodeProperties(n, (_key, encoded) => {
        if (isObj(encoded)) extraAttrs += formatEncodedAttrs(encoded);
      });
      if (!extraAttrs) return html;
      const closeIdx = html.indexOf('>');
      if (closeIdx <= 0) return html;
      return `${html.slice(0, closeIdx)}${extraAttrs}${html.slice(closeIdx)}`;
    };

    const serializeNode = (n: Descendant, index: number): string => {
      if (isTextNode(n)) return serializeLeaf(n);
      const childrenHtml = n.children.map(serializeNode).join('');
      const elCodec = htmlCodecs?.get(n.type);
      if (elCodec && !elCodec.__isMark) {
        if (isFunction(elCodec.serialize)) {
          try {
            const res = elCodec.serialize(n, { childrenHtml });
            if (isString(res)) {
              return applyElementPropertyCodecs(n, res);
            }
          } catch {
            // Fall through to generic serialization
          }
        }
        if (isFunction(elCodec.encode)) {
          try {
            const encoded = elCodec.encode({
              childrenHtml,
              content: childrenHtml,
              element: n,
              node: n,
              preserve: () => {},
            });
            if (isString(encoded)) {
              return applyElementPropertyCodecs(n, encoded);
            }
            if (isObj(encoded)) {
              const rec = encoded;
              const tag = sanitizeTag(isString(rec.tag) ? rec.tag : '');
              const attrsStr = formatEncodedAttrs(rec);
              let innerHtml = childrenHtml;
              if (isString(rec.children)) {
                innerHtml = rec.children;
              } else if (Array.isArray(rec.children)) {
                innerHtml = (rec.children as readonly unknown[])
                  .map((part) => {
                    if (isString(part)) return part;
                    if (
                      isObj(part) &&
                      typeof (part as { readonly text?: unknown }).text ===
                        'string'
                    ) {
                      return escapeHtmlText(
                        (part as { readonly text: string }).text
                      );
                    }
                    return '';
                  })
                  .join('');
              }
              const base = VOID_TAGS.has(tag)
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
        const destination = isString(n.url)
          ? decideInterchangeUrl('navigation', n.url)
          : null;
        const safeHref = destination?.ok ? destination.url : null;
        const targetAttr =
          isString(n.target) && n.target.length > 0
            ? ` target="${escapeHtmlAttr(n.target)}"`
            : '';
        const hrefAttr = safeHref ? ` href="${escapeHtmlAttr(safeHref)}"` : '';
        return applyElementPropertyCodecs(
          n,
          `<a${hrefAttr}${targetAttr}>${childrenHtml}</a>`
        );
      }
      if (n.type === 'codeBlock') {
        const text = n.children
          .map((c) => (isTextNode(c) ? c.text : ''))
          .join('');
        const attrs: Record<string, string> = {
          'data-editor-html-code-trailing-newlines': String(
            text.match(/\n+$/)?.[0].length ?? 0
          ),
        };
        if (isString(n.language)) {
          attrs['data-editor-html-language'] = n.language;
        }
        if (isString(n.meta)) {
          attrs['data-editor-html-code-meta'] = n.meta;
        }
        return `<pre${formatEncodedAttrs({
          attributes: attrs,
        })}><code>${escapeHtmlText(text)}</code></pre>`;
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

    return nodes.map(serializeNode).join('');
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
      const mapped = { ...node, children: node.children.map(mapNode) };
      if (useHeadingLevel && /^h[1-6]$/.test(node.type)) {
        return {
          ...mapped,
          level: Number(node.type.slice(1)),
          type: 'heading',
        };
      }
      if (useTableCell && (node.type === 'td' || node.type === 'th')) {
        return {
          ...mapped,
          ...(node.type === 'th' ? { header: true } : {}),
          type: 'tableCell',
        };
      }
      if (useTableRow && node.type === 'tr') mapped.type = 'tableRow';
      if (useImageName && node.type === 'img') mapped.type = 'image';
      return mapped;
    };
    return nodes.map(mapNode);
  };
  const decodeClipboardSlicePayload = (raw: string) =>
    parseFragment(
      raw,
      (parsed) => {
        if (!isObj(parsed) || Array.isArray(parsed)) return null;
        const { slice } = parsed;
        return isObj(slice) && !Array.isArray(slice) ? slice : parsed;
      },
      true
    );
  const parseHtmlFallback = (html: string): readonly Descendant[] => {
    const codec = getPort<any>(HtmlCodecPort);
    const { kit } = rt.getEditor();
    const htmlCodecs = kit.codecs.get('html');
    const knownMarkKeys = new Set<string>(kit.pluginsByKey.keys());
    if (htmlCodecs) {
      for (const k of htmlCodecs.keys()) knownMarkKeys.add(k);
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
          knownMarkKeys,
          schema: kit.schema,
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
    if (isFunction(mdApi?.deserialize)) {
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
    const { nodes } = rt.getEditor().kit.schema;
    if (imgMatch && (nodes.has('img') || nodes.has('image'))) {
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
  const isSetContentRoot = (root: string | undefined) => {
    if (!root || root === 'main') return false;
    const doc = read.value();
    return visitAllRootRefs(
      doc.children,
      doc.roots,
      (ref, node, slot, owner) => {
        if (ref !== root || owner === root) return false;
        const slots = rt
          .getEditor()
          .kit.schema.getElementContentRoots(node.type);
        if (!slots || !Object.hasOwn(slots, slot)) return false;
        const rule = slots[slot];
        return (
          isObj(rule) && isObj(rule.structure) && rule.structure.kind === 'set'
        );
      }
    );
  };
  const getCoordinator = () => getEditorHistoryCoordinator(rt.getEditor());
  const replaceClipboardSlice = (slice: unknown, tx?: Transaction): boolean => {
    const steps = inputSteps.get(rt.getSession()) ?? (() => tx?.steps);
    const before = steps()?.length;
    const ed = rt.getEditor();
    const effects = () => EDITOR_INTERNALS.get(ed)?.activeEffectCount?.();
    const beforeEffects = effects();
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
        s.content[0].indent === undefined &&
        s.content[0].listType === undefined &&
        s.content[0].children.every(
          (c) =>
            isTextNode(c) ||
            (isElementNode(c) && ed.kit.schema.isInline(c.type))
        ) &&
        (s.openStart ?? 0) === 0 &&
        (s.openEnd ?? 0) === 0
      ) {
        // A closed start lets the heading replace an empty paragraph.
        const paragraph =
          s.content[0].type === 'paragraph' || s.content[0].type === 'p';
        normalizedSlice = { ...s, openEnd: 1, openStart: paragraph ? 1 : 0 };
      }
    }
    const sel = tx?.selection() ?? read.selection();
    const point = !sel && read.points.end([], scopedRoot);
    const options = point
      ? {
          at: {
            anchor: point,
            focus: point,
            kind: 'text' as const,
            ...(scopedRoot !== undefined ? { root: scopedRoot } : {}),
          },
        }
      : undefined;
    return (
      ed.update({ tags: ['paste'] }).slice.replace(normalizedSlice, options) !==
        null ||
      steps()?.length !== before ||
      effects() !== beforeEffects
    );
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
      let cutRoot = scopedRoot;
      const rawPaths: Path[] = [];
      const selectCutRoot = (root: unknown) => {
        if (isString(root) && root && root !== 'main') cutRoot = root;
      };
      selectCutRoot(options?.root);
      const at = options?.at ?? read.selection();
      const pushPath = (path: unknown) => {
        if (
          Array.isArray(path) &&
          path.length &&
          path.every((n) => isNumber(n))
        ) {
          rawPaths.push(path);
        }
      };
      if (isObj(at) && !Array.isArray(at)) {
        const implicit = options?.at == null;
        if (!implicit || at.kind === 'node' || at.kind === 'text') {
          selectCutRoot(at.root);
        }
        if (at.kind === 'node' && Array.isArray(at.paths)) {
          at.paths.forEach(pushPath);
        }
        if (
          implicit &&
          at.kind === 'text' &&
          isPointLike(at.anchor) &&
          at.anchor.path.length
        ) {
          rawPaths.push([at.anchor.path[0]]);
        }
      } else {
        for (const key of Array.isArray(at) ? at : [at]) {
          if (!isNumber(key) && !isString(key)) {
            pushPath(key);
            continue;
          }
          const getPath = (root?: string) =>
            read.nodes.get(key as any, root)?.[1];
          const direct = getPath(cutRoot);
          if (direct?.length) rawPaths.push(direct);
          else if (cutRoot === undefined) {
            for (const name of Object.keys(rt.getProjectedRead().roots)) {
              const found = getPath(name);
              if (found?.length) {
                cutRoot = name;
                rawPaths.push(found);
                break;
              }
            }
          }
        }
      }
      const cutPaths = dedupeNodeSelectionPaths(rawPaths);
      if (!cutPaths.length) return false;

      const capturedKeys: string[] = [];
      for (const path of cutPaths) {
        const key = read.key(path, cutRoot);
        if (key !== null) capturedKeys.push(String(key));
      }
      const cutSelection: Selection = {
        kind: 'node',
        paths: cutPaths,
        ...(cutRoot !== undefined ? { root: cutRoot } : {}),
      };
      const exportedSlice = read.slice.export({ at: cutSelection });
      if (!exportedSlice.content.length) return false;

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
      const escapedAttr = escapeHtmlAttr(sliceJson);
      const escapedFragment = escapeHtmlAttr(
        captured['application/x-editor-fragment'] ??
          encodeEditorFragment({ version: 1, slice: exportedSlice })
      );
      const cutId = `cut_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      const cutHtml = rawHtml.startsWith('<div ')
        ? rawHtml.replace('<div ', `<div data-editor-cut="${cutId}" `)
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
        isFunction(clipboardApi?.write) &&
        isFunction(win?.ClipboardItem) &&
        isFunction(win?.Blob)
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
      } else if (isFunction(clipboardApi?.writeText)) {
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
    insertData: (incoming?: {
      readonly files?: unknown;
      readonly getData?: (type: string) => string;
      readonly types?: readonly string[];
    }) => {
      if (rt.isWriteBlocked() || !incoming?.getData) return false;
      let activePaste: Transaction | undefined;
      const applyPasteSlice = (slice: unknown) =>
        replaceClipboardSlice(slice, activePaste);
      const paste = (dataTransfer: typeof incoming): boolean =>
        rt.runWithCommandMiddleware('insertData', dataTransfer, () => {
          const pluginSlice = decodePluginTransferFormats(
            rt.getEditor(),
            dataTransfer
          );
          if (pluginSlice) {
            return applyPasteSlice(pluginSlice);
          }
          const parsed = clipboardObj.readSlice(dataTransfer);
          if (parsed.kind === 'slice') {
            return applyPasteSlice(parsed.slice);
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
            const changes = inputSteps.get(rt.getSession());
            const before = changes?.().length;
            if (
              (pastePt &&
                runKitInputRules(
                  ed,
                  read,
                  'paste',
                  pastePt,
                  pasteRoot,
                  rawPlainText,
                  activePaste
                )) ||
              changes?.().length !== before
            ) {
              return true;
            }
          }
          const applyRich = (
            nodes: readonly Descendant[],
            slice?: ContentSlice | null
          ) => {
            if (!nodes.length) return undefined;
            if (
              applyPasteSlice({
                ...slice,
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
            return undefined;
          };
          if (
            parsed.kind === 'html' &&
            !isPlainTextClipboardHtml(parsed.html, rawPlainText)
          ) {
            const decoded = editorHtmlTransfers.get(ed)?.decode(parsed.html, {
              getData: (mime) => dataTransfer.getData?.(mime) ?? '',
              types: dataTransfer.types ?? [],
              files: dataTransfer.files,
            });
            const fragment =
              decoded === undefined
                ? parseHtmlFallback(parsed.html)
                : (decoded?.content ?? []);
            const handled = applyRich(
              fragment.length &&
                fragment.every(
                  (n) => isTextNode(n) || ed.kit.schema.isInline(n)
                )
                ? [{ type: 'paragraph', children: fragment }]
                : fragment,
              decoded
            );
            if (handled !== undefined) return handled;
          }
          const text =
            parsed.kind === 'text'
              ? parsed.text
              : parsed.kind === 'markdown'
                ? parsed.markdown
                : rawPlainText;
          if (
            parsed.kind === 'markdown' ||
            (text && looksLikeMarkdownPaste(text))
          ) {
            const handled = applyRich(parseMarkdownPaste(text) ?? []);
            if (handled !== undefined) return handled;
          }
          if (text) {
            const sel = activePaste?.selection() ?? read.selection();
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
              t.tags.add('paste');
              if (!sel && lines.length === 1) {
                const at = read.points.end([], scopedRoot);
                if (at) {
                  t.text.insert(normalizedText, { at, root: scopedRoot });
                  return;
                }
              }
              if (sel?.kind === 'text') {
                if (!read.selection.isCollapsed()) {
                  t.slice.delete();
                }
                const cur = t.selection();
                if (cur?.kind === 'text') {
                  const targetRoot = cur.root ?? scopedRoot;
                  for (const [i, line] of lines.entries()) {
                    if (i) {
                      t.break.insert(
                        targetRoot === undefined
                          ? undefined
                          : { root: targetRoot }
                      );
                    }
                    if (activeMarks !== null) t.setStoredMarks(activeMarks);
                    if (line) t.text.insert(line, { root: targetRoot });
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
        });
      if (
        !rt
          .getEditor()
          .kit.inputRules.some(
            (r) => r.target === 'insertData' || ('on' in r && r.on === 'paste')
          ) &&
        !rt.getEditor().kit.pluginsByKey.has('upload')
      ) {
        return paste(incoming);
      }
      let handled = false;
      rt.tx(
        (t) => {
          activePaste = t;
          t.tags.add('paste');
          const steps = inputSteps.get(rt.getSession()) ?? (() => t.steps);
          const n = steps().length;
          handled = true;
          dispatchInput(
            rt,
            t,
            'insertData',
            incoming.getData?.('text/plain') ?? '',
            (replacement) => {
              const transfer =
                isObj(replacement) && 'getData' in replacement
                  ? (replacement as typeof incoming)
                  : incoming;
              handled = paste(transfer) || steps().length > n;
            },
            incoming
          );
        },
        { merge: false }
      );
      return handled;
    },
    readSlice: (dataTransfer?: {
      readonly getData?: (type: string) => string;
    }) => {
      if (!dataTransfer?.getData) return { kind: 'empty' as const };
      const rawSlice = readFragmentData(
        dataTransfer.getData.bind(dataTransfer)
      );
      const slice = rawSlice && decodeClipboardSlicePayload(rawSlice);
      if (slice) return { kind: 'slice' as const, slice };
      const html = dataTransfer.getData('text/html');
      if (html) {
        const embedded = embeddedFragment(html);
        const parsed = embedded && decodeClipboardSlicePayload(embedded);
        if (parsed) return { kind: 'slice' as const, slice: parsed };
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
      const exportedSlice = read.slice.export();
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
      if (!isObj(slice)) return;
      const formats = options?.formats;
      const sliceNodes: readonly Descendant[] = Array.isArray(slice.content)
        ? slice.content
        : Array.isArray(slice.fragment)
          ? slice.fragment
          : [];
      const json = JSON.stringify(slice);
      const escapedAttr = escapeHtmlAttr(json);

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
            isString(rec.listType) && rec.listType.length > 0
              ? rec.listType
              : isString(rec.listStyleType) && rec.listStyleType.length > 0
                ? rec.listStyleType
                : undefined;
          let body = extractNodeText(n.children);
          if (
            ['image', 'file', 'video', 'audio', 'mediaEmbed'].includes(n.type)
          ) {
            const title = n.alt ?? n.name;
            const label = body.trim() || (isString(title) ? title : '');
            const sourceUrl = n.sourceUrl ?? n.url;
            const url = isString(sourceUrl) ? sourceUrl : '';
            body = label && url ? `${label} (${url})` : label || url;
          }
          if (rawListType) {
            const rawIndent = rec.indent;
            const indent =
              isNumber(rawIndent) && Number.isFinite(rawIndent)
                ? Math.max(0, Math.floor(rawIndent))
                : 1;
            const indentPrefix = '  '.repeat(Math.max(0, indent - 1));
            for (const depth of [...orderedCounts.keys()]) {
              if (depth > indent) orderedCounts.delete(depth);
            }
            let marker: string;
            if (ORDERED_LIST_TYPES.has(rawListType)) {
              const listStart =
                isNumber(rec.listStart) && Number.isFinite(rec.listStart)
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
      const mappedHtml =
        formats?.['text/html'] ??
        editorHtmlTransfers.get(rt.getEditor())?.encode(sliceNodes);
      const baseHtml =
        mappedHtml === undefined
          ? serializeNodesToHtml(sliceNodes)
          : mappedHtml;
      const encodedFragment = encodeEditorFragment({ version: 1, slice });
      const wrappedHtml = `<div ${CLIPBOARD_SLICE_ATTR}="${escapedAttr}" data-editor-fragment="${encodedFragment}" data-editor-fragment-format="x-editor-fragment">${baseHtml}</div>`;

      dataTransfer.setData(CLIPBOARD_SLICE_MIME, json);
      dataTransfer.setData(CLIPBOARD_FRAGMENT_MIME, json);
      dataTransfer.setData('application/x-editor-fragment', encodedFragment);
      dataTransfer.setData('text/plain', plainText);
      if (baseHtml !== null) dataTransfer.setData('text/html', wrappedHtml);
      const ed = rt.getEditor();
      const written = new Set<string>();
      for (const { format, context } of getTransferFormats(ed)) {
        const { mimeType } = format;
        if (!format.encode || written.has(mimeType)) continue;
        try {
          const encoded = format.encode({ ...context, slice });
          if (isString(encoded) && encoded) {
            dataTransfer.setData(mimeType, encoded);
            written.add(mimeType);
          }
        } catch (error) {
          reportTransferError(error);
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
        if (isFunction(item)) {
          fn = item as (viewEditor: Editor, t: unknown) => unknown;
        } else if (
          isObj(item) &&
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
    parseHtmlFallback(isString(html) ? html : '');
  const htmlOk = <T, E extends Record<string, unknown> = Record<string, never>>(
    data: T,
    extra?: E
  ) => ({ data, diagnostics: [], ok: true as const, ...extra });
  type TransferWriter = { setData?: (type: string, value: string) => void };
  const transferCopy = (dataTransfer?: TransferWriter) => {
    dataTransfer?.setData?.('text/plain', read.text.string());
    dataTransfer?.setData?.('text/html', serializeNodesToHtml(read.children()));
  };
  const transferText = (
    plan: Extract<ReturnType<typeof evaluateTransferPlan>, { admitted: true }>,
    intent: 'copy' | 'move'
  ) => {
    const { text } = plan;
    if (!text) return { reason: 'source-missing', status: 'refused' };
    const commit = rt.tx(
      (t) => {
        let target = text.point;
        if (intent === 'move') {
          t.text.delete({
            at: { kind: 'text', ...text.range },
            root: plan.fromRoot,
          });
          if (!t.steps.length) return;
          for (const step of t.steps) {
            target = mapPoint(target, step, plan.targetRoot) ?? target;
          }
        }
        if (text.slice && text.slice.openEnd === 0) {
          t.slice.replace(text.slice, { at: target, root: plan.targetRoot });
        } else {
          t.text.insert(text.value, { at: target, root: plan.targetRoot });
        }
      },
      { merge: false, origin: `transfer:${intent}` }
    );
    return commit
      ? { at: read.selection(), status: intent === 'move' ? 'moved' : 'copied' }
      : { reason: 'policy', status: 'refused' };
  };
  const transferInsertData = (dataTransfer?: {
    getData?: (type: string) => string;
  }) => {
    clipboardObj.insertData(dataTransfer);
  };

  const parseDocument = (html = '') => {
    const document = { children: parseHtml(html) };
    return htmlOk(document, { document });
  };
  const replay =
    (method: 'undo' | 'redo') =>
    (opts?: Readonly<Record<string, unknown>>): HistoryResult => {
      if (rt.isWriteBlocked()) {
        return {
          reason: rt.isDestroyed() ? 'destroyed' : 'read-only',
          status: 'blocked',
        };
      }
      const coordinator = getCoordinator();
      if (coordinator && opts === undefined) {
        return coordinator[method]() as HistoryResult;
      }
      const port = rt.getHistoryPort();
      const result = method === 'undo' ? 'undoResult' : 'redoResult';
      if (port?.[result]) return port[result](opts);
      return { status: port?.[method]() ? 'applied' : 'empty' };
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
      redo: replay('redo'),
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
      undo: replay('undo'),
    },
    html: {
      parse: parseDocument,
      parseDocument,
      parseSlice: (html = '') => {
        const slice = { content: parseHtml(html), openEnd: 0, openStart: 0 };
        return htmlOk(slice, { slice });
      },
      serialize: (
        input?: DocumentValue | readonly Descendant[] | Record<string, unknown>
      ) => {
        const rec = isObj(input) && !Array.isArray(input) ? input : null;
        const nodes: readonly Descendant[] = Array.isArray(input)
          ? input
          : Array.isArray(rec?.children)
            ? rec.children
            : Array.isArray(rec?.nodes)
              ? rec.nodes
              : isString(rec?.root) && rec.root.length > 0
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
      copy: (input?: TransferWriter) =>
        rt.runWithCommandMiddleware('transfer.copy', input, (resolved) => {
          if (!isObj(resolved) || !('to' in resolved)) {
            transferCopy(input);
            return undefined;
          }
          const plan = evaluateTransferPlan(rt, read, resolved, 'copy', true);
          if (!plan.admitted) return { reason: plan.reason, status: 'refused' };
          if (plan.text) return transferText(plan, 'copy');
          const target = plan.targetEdge;
          if (!target || plan.sideDrop) {
            return { reason: 'target-missing', status: 'refused' };
          }
          const { edge, path } = target;
          const parent = read.node(path, plan.targetRoot);
          if (!isElementNode(parent)) {
            return { reason: 'target-missing', status: 'refused' };
          }
          const to =
            edge === 'inside'
              ? [...path, parent.children.length]
              : [
                  ...path.slice(0, -1),
                  (path.at(-1) ?? 0) + (edge === 'after' ? 1 : 0),
                ];
          const commit = rt.tx(
            (t) => {
              t.blocks.duplicate({
                at: {
                  kind: 'node',
                  paths: plan.sourceEntries.map(([, p]) => p),
                },
                root: plan.targetRoot,
                to,
              });
            },
            { merge: false, origin: 'transfer:copy' }
          );
          return commit
            ? { at: to, status: 'copied' }
            : { reason: 'policy', status: 'refused' };
        }),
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
      move: (input?: unknown) =>
        rt.runWithCommandMiddleware('transfer.move', input, (resolved) => {
          const plan = evaluateTransferPlan(rt, read, resolved, 'move', true);
          if (!plan.admitted) {
            return { reason: plan.reason, status: 'refused' as const };
          }
          if (plan.text) return transferText(plan, 'move');
          if (plan.sideDrop) {
            const { column, side, targetEntry } = plan.sideDrop;
            const [targetNode, targetPath] = targetEntry;
            const sourceCopies = plan.sourceEntries.map(([node]) =>
              cloneValue(node)
            );
            const position = side === 'start' ? 0 : 1;
            const commit = rt.tx(
              (t) => {
                const adjustedTarget = (column?.path ?? targetPath).slice();
                const sameRoot = plan.fromRoot === plan.targetRoot;
                for (let i = plan.sourceEntries.length - 1; i >= 0; i--) {
                  const srcPath = plan.sourceEntries[i][1];
                  if (
                    sameRoot &&
                    srcPath.length <= adjustedTarget.length &&
                    pathStartsWith(adjustedTarget, srcPath.slice(0, -1)) &&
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
                const index =
                  (adjustedTarget.at(-1) ?? 0) + (column ? position : 0);
                const weight = column?.weight ?? 50;
                const moved = {
                  type: 'column',
                  children: sourceCopies,
                  ...(weight === 1 ? {} : { width: weight }),
                };
                const focusPath = [...destParent, index];
                if (column) {
                  t.insertNodes(destParent, index, [moved], plan.targetRoot);
                } else {
                  const kept = {
                    type: 'column',
                    children: [cloneValue(targetNode)],
                    width: 50,
                  };
                  const children = position ? [kept, moved] : [moved, kept];
                  t.removeNodes(destParent, index, 1, plan.targetRoot);
                  t.insertNodes(
                    destParent,
                    index,
                    [{ type: 'columnGroup', children }],
                    plan.targetRoot
                  );
                  focusPath.push(position);
                }
                const pt = t.points.start([...focusPath, 0], plan.targetRoot);
                if (pt) t.selection.set(pt);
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
        }),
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
      if (isString(prop) && prop !== 'then' && prop !== 'toJSON') {
        return rt.resolveInstalledPluginApi([prop]);
      }
      return undefined;
    },
    has(target, prop) {
      if (prop in target) return true;
      if (isString(prop) && prop !== 'then' && prop !== 'toJSON') {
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
