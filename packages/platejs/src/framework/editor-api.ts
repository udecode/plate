import { cloneValue, pathCompare, pathStartsWith } from '../core/clone';
import {
  type EditorSurfaceRuntime,
  EMPTY_CHILDREN,
  EDITOR_INTERNALS,
} from '../core/commit-pipeline';
import { getEditorHistoryCoordinator } from '../core/editor';
import { decodePluginTransferFormats } from '../core/editor-api';
import { getTransferFormats } from '../core/editor-plugins';
import {
  evaluateTransferPlan,
  getOrderedSelectionEndpointsFromView,
} from '../core/editor-read';
import type {
  Editor,
  EditorApi,
  EditorRead,
  RootScope,
  RootTransaction,
} from '../core/editor-types';
import {
  runKitInputRules,
  runTextDelete,
  runTextInsert,
  SEMANTIC_COMMAND_META,
} from '../core/editor-update';
import { dispatchInput, inputSteps } from '../core/input-rules';
import { withPluginProperties } from '../core/plugin-properties';
import {
  nonEmptyString,
  isNumber,
  isString,
  isFunction,
  isObj,
} from '../core/plugin-utils';
import { DOMHostPort } from '../core/ports';
import { decodeHtmlEntities, escapeHtmlAttr } from '../core/render-values';
import { mapPoint } from '../core/step-mapping';
import {
  CLIPBOARD_SLICE_MIME,
  CLIPBOARD_FRAGMENT_MIME,
  readFragmentData,
  parseFragment,
  embeddedFragment,
  editorHtmlTransfers,
  encodeEditorFragment,
  reportTransferError,
} from '../core/transfer-formats';
import { type ContentSlice, NodeApi } from '../core/tree-api';
import {
  dedupeNodeSelectionPaths,
  visitAllRootRefs,
  type Transaction,
} from '../core/tx';
import { isPointLike } from '../core/tx-delete';
import { optRoot, parentAndIndex } from '../core/tx-utils';
import type {
  Commit,
  Descendant,
  HistoryResult,
  Path,
  Selection,
} from '../core/types';
import { isElementNode, isTextNode } from '../core/types';

// oxlint-disable-next-line plate/no-branded-value -- legacy clipboard HTML attribute wire format compatibility; expires 2027-03-15; approved zbeyens
const CLIPBOARD_SLICE_ATTR = 'data-plate-slice';

export { createEditorUpdate } from '../core/editor-api';

// Simple link wrappers can trigger paste rules, but still need rich decoding if declined.
function clipboardHtmlKind(html: string, text: string, checkLink: boolean) {
  if (!text) return 'rich';
  if (html === text || !/<[a-z!/]/i.test(html)) return 'plain';
  const match = /[<]!--StartFragment-->([\s\S]*?)[<]!--EndFragment-->/i.exec(
    html
  );
  const fragment = (match?.[1] ?? html)
    .replace(/[<]!--[\s\S]*?-->/g, '')
    .replace(/<!doctype[^>]*>/gi, '')
    .replace(/<meta\b[^>]*>/gi, '')
    .replace(/<\/?(?:html|head|body)\s*>/gi, '');
  const decode = (value: string) =>
    decodeHtmlEntities(value).replace(/\r\n?/g, '\n');
  if (
    !/<[a-z!/]/i.test(fragment) &&
    decode(fragment) === text.replace(/\r\n?/g, '\n')
  ) {
    return 'plain';
  }
  if (!checkLink) return 'rich';
  const label = text.trim();
  if (!label) return 'rich';
  const stripped = fragment.replace(/<\/?(?:p|div|span|a)\b[^>]*>/gi, '');
  if (/<[a-z!/]/i.test(stripped) || decode(stripped).trim() !== label) {
    return 'rich';
  }
  const href = /<a\b[^>]*\bhref=(?:"([^"]*)"|'([^']*)')[^>]*>/i.exec(fragment);
  return !href || decodeHtmlEntities(href[1] ?? href[2] ?? '').trim() === label
    ? 'simple'
    : 'rich';
}

const DOM_NULL_METHODS =
  'editable findEventRange resolveDOMNode resolveDOMPoint resolveDOMRange resolveEventRange resolveNode resolveRange resolveRangeRect resolveWindow visibleRect root scroll toDOMNode toDOMRange toEditorRange toNode toPath'.split(
    ' '
  );

const ROOT_TX_METHODS =
  'deleteText insertNodes insertText joinNodes removeNodes setLeafMarks setNodeProps'.split(
    ' '
  );

function createHistoryApi(rt: EditorSurfaceRuntime): EditorApi['history'] {
  const blocked = (): HistoryResult => ({
    reason: rt.isDestroyed() ? 'destroyed' : 'read-only',
    status: 'blocked',
  });
  const getCoordinator = () => getEditorHistoryCoordinator(rt.getEditor());
  const histCan = (method: 'canRedo' | 'canUndo') => () =>
    rt.isWriteBlocked()
      ? false
      : (getCoordinator()?.[method]() ??
        rt.getHistoryPort()?.[method]() ??
        false);

  const replay =
    (method: 'undo' | 'redo') =>
    (opts?: Readonly<Record<string, unknown>>): HistoryResult => {
      if (rt.isWriteBlocked()) return blocked();
      const coordinator = getCoordinator();
      if (coordinator && opts === undefined) {
        return coordinator[method]() as HistoryResult;
      }
      const port = rt.getHistoryPort();
      const result = method === 'undo' ? 'undoResult' : 'redoResult';
      if (port?.[result]) return port[result](opts);
      return { status: port?.[method]() ? 'applied' : 'empty' };
    };
  return {
    canRedo: histCan('canRedo'),
    canUndo: histCan('canUndo'),
    clear: () => {
      if (!rt.isWriteBlocked()) rt.getHistoryPort()?.clear();
    },
    hasRedo: histCan('canRedo'),
    hasUndo: histCan('canUndo'),
    pending: () =>
      getCoordinator()?.pending?.() ?? rt.getHistoryPort()?.pending?.() ?? null,
    record: (effect, value, opts) =>
      rt.isWriteBlocked()
        ? { status: 'skipped' }
        : (rt.getHistoryPort()?.record?.(effect, value, opts) ?? {
            status: 'skipped',
          }),
    redo: replay('redo'),
    register: (effect, opts) =>
      rt.isWriteBlocked()
        ? () => {}
        : (rt.getHistoryPort()?.register?.(effect, opts) ?? (() => {})),
    revert: (target, opts) =>
      rt.isWriteBlocked()
        ? blocked()
        : (rt.getHistoryPort()?.revert?.(target, opts) ?? {
            status: 'empty',
          }),
    undo: replay('undo'),
  };
}

export function isRevealContribution(item: unknown): item is {
  readonly value: (editor: Editor, target: unknown) => unknown;
} {
  return (
    isObj(item) &&
    (item.point as { readonly id?: unknown } | undefined)?.id ===
      'dom.revealTarget' &&
    typeof item.value === 'function'
  );
}

function createDomApi(rt: EditorSurfaceRuntime, clipboard: unknown) {
  const getDomPort = () =>
    rt.isDestroyed() ? undefined : rt.getEditor().getPort(DOMHostPort);
  const domCall =
    (method: string, fallback: unknown = null) =>
    (...args: unknown[]) => {
      const host = getDomPort();
      return host
        ? (Reflect.get(host, method)?.apply(host, args) ?? fallback)
        : fallback;
    };
  const drag = () => getDomPort()?.drag as EditorApi['dom']['drag'];
  const domObj: Record<string, unknown> = {
    blur: () => {
      getDomPort()?.blur();
      rt.setFocused(false);
    },
    clipboard,
    deselect: () => {
      if (!rt.isWriteBlocked()) {
        rt.tx((t) => {
          t.selection.set(null);
        });
      }
    },
    drag: {
      indicate: (...args: unknown[]) => drag()?.indicate?.(...args),
      resolveTarget: (...args: unknown[]) =>
        drag()?.resolveTarget?.(...args) ?? null,
      start: (...args: unknown[]) => drag()?.start?.(...args) ?? null,
    },
    focus: (opts?: Record<string, unknown>) => {
      const host = getDomPort();
      const ok = host ? host.focus(opts) : true;
      if (ok) rt.setFocused(true);
      return ok;
    },
    isFocused: rt.isFocused,
    isReadOnly: rt.isReadOnly,
    redrawBlocks: (keys?: ReadonlyArray<string | number>) => {
      getDomPort()?.redrawBlocks?.(keys);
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
        const fn =
          typeof item === 'function'
            ? item
            : isRevealContribution(item)
              ? item.value
              : undefined;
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
    return Boolean(getDomPort()?.reveal?.(target, opts) || revealedByContrib);
  };

  return domObj as unknown as EditorApi['dom'];
}

export function createMountedApi(rt: EditorSurfaceRuntime): EditorApi {
  const api = {
    dom: createDomApi(rt, {
      insertData: (data: { getData: (type: string) => string }) => {
        if (rt.isWriteBlocked()) return false;
        const text = data.getData('text/plain');
        return !!text && !!rt.tx((tx) => tx.text.insert(text));
      },
    }),
    history: createHistoryApi(rt),
  };
  return withPluginProperties(api as EditorApi, (key) =>
    rt.resolveInstalledPluginApi([key])
  );
}

export function createEditorApi(
  rt: EditorSurfaceRuntime,
  read: EditorRead
): EditorApi {
  const { scopedRoot } = rt;
  const runTx = (fn: (t: Transaction) => void): Commit | null =>
    rt.isWriteBlocked() ? null : rt.tx(fn);
  const runSemanticTx = (fn: (t: Transaction) => void): Commit | null =>
    rt.isWriteBlocked() ? null : rt.tx(fn, SEMANTIC_COMMAND_META);
  const adaptParsedHtmlNodes = (
    nodes: readonly Descendant[]
  ): readonly Descendant[] => {
    const schemaNodes = rt.getEditor().kit.schema.nodes;
    const useHeadingLevel =
      schemaNodes.has('heading') && !schemaNodes.has('h1');
    const table = schemaNodes.has('table');
    const useTableCell =
      (table || schemaNodes.has('tableCell')) && !schemaNodes.has('td');
    const useTableRow =
      (table || schemaNodes.has('tableRow')) && !schemaNodes.has('tr');
    const useImageName = schemaNodes.has('image') && !schemaNodes.has('img');
    const mapNode = (node: Descendant): Descendant => {
      if (!isElementNode(node)) return node;
      const mapped = { ...node, children: node.children.map(mapNode) };
      if (useHeadingLevel && /^h[1-6]$/.test(node.type)) {
        return { ...mapped, level: Number(node.type[1]), type: 'heading' };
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
  const isSetContentRoot = () => {
    if (!scopedRoot || scopedRoot === 'main') return false;
    const doc = read.value();
    return visitAllRootRefs(
      doc.children,
      doc.roots,
      (ref, node, slot, owner) => {
        if (ref !== scopedRoot || owner === scopedRoot) return false;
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
  const replaceClipboardSlice = (slice: unknown, tx?: Transaction): boolean => {
    const steps = inputSteps.get(rt.getSession()) ?? (() => tx?.steps);
    const before = steps()?.length;
    const ed = rt.getEditor();
    const effects = () => EDITOR_INTERNALS.get(ed)?.activeEffectCount?.();
    const beforeEffects = effects();
    let normalizedSlice = slice;
    if (
      isObj(slice) &&
      Array.isArray(slice.content) &&
      slice.content.length === 1
    ) {
      const [node] = slice.content;
      if (isElementNode(node)) {
        const paragraph = node.type === 'paragraph' || node.type === 'p';
        if (
          (paragraph ||
            node.type === 'heading' ||
            /^h[1-6]$/.test(node.type)) &&
          node.indent === undefined &&
          node.listType === undefined &&
          node.children.every(
            (c) =>
              isTextNode(c) ||
              (isElementNode(c) && ed.kit.schema.isInline(c.type))
          ) &&
          (slice.openStart ?? 0) === 0 &&
          (slice.openEnd ?? 0) === 0
        ) {
          // A closed start lets the heading replace an empty paragraph.
          normalizedSlice = {
            ...slice,
            openEnd: 1,
            openStart: paragraph ? 1 : 0,
          };
        }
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
            ...optRoot(scopedRoot),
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
        if (Array.isArray(path) && path.length && path.every(isNumber)) {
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
        ...optRoot(cutRoot),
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
      const cutId = `cut_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      const cutHtml = rawHtml.startsWith('<div ')
        ? rawHtml.replace('<div ', `<div data-editor-cut="${cutId}" `)
        : `<div data-editor-fragment="${escapeHtmlAttr(captured['application/x-editor-fragment'])}" data-editor-cut="${cutId}" ${CLIPBOARD_SLICE_ATTR}="${escapeHtmlAttr(captured[CLIPBOARD_SLICE_MIME])}">${rawHtml}</div>`;

      const win = editorApi.dom.editable()?.ownerDocument?.defaultView;
      const clipboardApi = win?.navigator?.clipboard;
      try {
        if (
          typeof clipboardApi?.write === 'function' &&
          isFunction(win?.ClipboardItem) &&
          isFunction(win?.Blob)
        ) {
          const item = new win.ClipboardItem({
            'text/html': new win.Blob([cutHtml], { type: 'text/html' }),
            'text/plain': new win.Blob([plainText], { type: 'text/plain' }),
          });
          await clipboardApi.write([item]);
        } else if (typeof clipboardApi?.writeText === 'function') {
          await clipboardApi.writeText(plainText);
        } else return false;
      } catch {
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
      const commit = rt.tx(
        (t) => {
          t.nodes.remove({
            at: resolvedPaths.length
              ? { ...cutSelection, paths: resolvedPaths }
              : cutSelection,
            ...optRoot(cutRoot),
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
          const htmlKind =
            parsed.kind === 'html'
              ? clipboardHtmlKind(
                  parsed.html,
                  rawPlainText,
                  ed.kit.inputRules.length > 0
                )
              : 'plain';
          if (rawPlainText && ed.kit.inputRules.length && htmlKind !== 'rich') {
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
            if (read.selection()?.kind === 'node' || isSetContentRoot()) {
              return false;
            }
            return undefined;
          };
          if (parsed.kind === 'html' && htmlKind !== 'plain') {
            const html = editorHtmlTransfers.get(ed);
            const decoded: ContentSlice | null | undefined = html
              ? html.decode(parsed.html, {
                  getData: (mime) => dataTransfer.getData?.(mime) ?? '',
                  types: dataTransfer.types ?? [],
                  files: dataTransfer.files,
                })
              : (() => {
                  const parsedSlice = ed.api.html?.parseSlice(parsed.html);
                  return parsedSlice?.ok ? parsedSlice.slice : null;
                })();
            const fragment =
              decoded === undefined
                ? adaptParsedHtmlNodes(html?.parse(parsed.html) ?? [])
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
            if (sel?.kind !== 'text' && isSetContentRoot()) {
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
              if (isSetContentRoot()) {
                return;
              }
              t.insertNodes(
                [],
                read.blockCount(scopedRoot),
                lines.map((line) => ({
                  children: [{ ...activeMarks, text: line }],
                  type: 'paragraph',
                })),
                scopedRoot
              );
            });
            return commit !== null;
          }
          return false;
        });
      const { inputRules, pluginsByKey } = rt.getEditor().kit;
      if (
        !inputRules.some(
          (r) => r.target === 'insertData' || ('on' in r && r.on === 'paste')
        ) &&
        !pluginsByKey.has('upload')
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

      const ORDERED_LIST_TYPES = new Set([
        'decimal',
        'lower-alpha',
        'lower-roman',
        'numbered',
        'upper-alpha',
        'upper-roman',
      ]);

      const extractNodeText = (nodes: readonly Descendant[]): string => {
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
            inlineBuf += NodeApi.string(n);
            continue;
          }
          flushInline();
          if (!isElementNode(n)) continue;
          const rawListType =
            nonEmptyString(n.listType) ?? nonEmptyString(n.listStyleType);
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
            const rawIndent = n.indent;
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
              const nextNum =
                !orderedCounts.has(indent) &&
                isNumber(n.listStart) &&
                Number.isFinite(n.listStart)
                  ? Math.floor(n.listStart)
                  : (orderedCounts.get(indent) ?? 0) + 1;
              orderedCounts.set(indent, nextNum);
              marker = `${nextNum}. `;
            } else {
              orderedCounts.delete(indent);
              marker =
                rawListType === 'task' || rawListType === 'todo'
                  ? n.checked === true
                    ? '[x] '
                    : '[ ] '
                  : '- ';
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
      const ed = rt.getEditor();
      const html = editorHtmlTransfers.get(ed);
      const mappedHtml = formats?.['text/html'] ?? html?.encode(sliceNodes);
      const baseHtml =
        mappedHtml === undefined
          ? (html?.serialize(sliceNodes) ??
            ed.api.html?.serialize({ children: sliceNodes }).data ??
            null)
          : mappedHtml;
      const encodedFragment = encodeEditorFragment({ version: 1, slice });
      const wrappedHtml = `<div ${CLIPBOARD_SLICE_ATTR}="${escapedAttr}" data-editor-fragment="${encodedFragment}" data-editor-fragment-format="x-editor-fragment">${baseHtml}</div>`;

      dataTransfer.setData(CLIPBOARD_SLICE_MIME, json);
      dataTransfer.setData(CLIPBOARD_FRAGMENT_MIME, json);
      dataTransfer.setData('application/x-editor-fragment', encodedFragment);
      dataTransfer.setData('text/plain', plainText);
      if (baseHtml !== null) dataTransfer.setData('text/html', wrappedHtml);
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

  type TransferWriter = { setData?: (type: string, value: string) => void };
  const transferCopy = (dataTransfer?: TransferWriter) => {
    dataTransfer?.setData?.('text/plain', read.text.string());
    const html = editorHtmlTransfers.get(rt.getEditor());
    if (html) {
      dataTransfer?.setData?.('text/html', html.serialize(read.children()));
    }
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

  const editorApi = {
    deleteText: runTextDelete.bind(null, rt, read, runSemanticTx),
    dom: createDomApi(rt, clipboardObj),
    history: createHistoryApi(rt),
    insertNodes: (
      path: Path,
      index: number,
      nodes: readonly Descendant[],
      root?: string
    ) => runTx((t) => t.insertNodes(path, index, nodes, root ?? scopedRoot)),
    insertText: runTextInsert.bind(null, rt, read, runSemanticTx),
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
      check: read.transfer.check,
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
      cut: (dataTransfer?: TransferWriter) => {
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
                ...optRoot(ep.root),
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
          if (!plan.sideDrop && !plan.moves.length) {
            return { reason: 'no-op', status: 'refused' as const };
          }
          const commit = rt.tx(
            (t) => {
              if (!plan.sideDrop) {
                for (const step of plan.moves) {
                  t.moveNode(
                    step.from,
                    step.to,
                    plan.fromRoot,
                    plan.targetRoot
                  );
                }
                return;
              }
              const { column, side, targetEntry } = plan.sideDrop;
              const [targetNode, targetPath] = targetEntry;
              const sourceCopies = plan.sourceEntries.map(([node]) =>
                cloneValue(node)
              );
              const position = side === 'start' ? 0 : 1;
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
                const [parent, sourceIndex] = parentAndIndex(srcPath);
                t.removeNodes(parent, sourceIndex, 1, plan.fromRoot);
              }
              const [destParent, targetIndex] = parentAndIndex(adjustedTarget);
              const index = targetIndex + (column ? position : 0);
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
        }),
      paste: transferInsertData,
    },
  } as unknown as EditorApi;

  for (const [prop, keys] of [
    ['html', ['html']],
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

  return withPluginProperties(editorApi, (key) =>
    rt.resolveInstalledPluginApi([key])
  );
}

export function createRootScope(
  rt: {
    readonly api: EditorApi;
    readonly read: EditorRead;
  } & Pick<EditorSurfaceRuntime, 'scopedRoot' | 'tx'>,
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
