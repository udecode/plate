import {
  ContentSlice,
  type ContentSlice as ContentSliceValue,
  type Descendant,
  defineCommand,
  type Editor,
  type EditorStateView,
  type EditorUpdateTransaction,
  editorCommands,
  type GridCellSelection,
  type NodeKey,
  type NodeSelection,
  NodeApi as PliteNode,
  type Path,
  PathApi,
  type Point,
  PointApi,
  type Range,
  RangeApi,
  SelectionApi,
  type Value,
} from '../..';
import { isAuthoredPreview } from '../../core/authored-runtime';
import { registerImplicitTargetCommand } from '../../core/command-definition';
import {
  dispatchCommand,
  evaluateCommandWithState,
  getActiveCommandEditor,
} from '../../core/command-registry';
import {
  getEditorRuntimeOwner,
  getEditorRuntimeRoot,
} from '../../core/editor-runtime';
import { resolveFragmentDeletedRange } from '../../core/fragment-deleted-range';
import { importContentSlice } from '../../core/import-content-slice';
import {
  armCutSession,
  collectMovedAnchors,
  dispatchPaste,
  landPaste,
} from '../../core/moved-anchors';
import {
  hasNonWritableAt,
  hasReadOnlyOwnerRoot,
} from '../../core/non-writable';
import { getInstalledPlugin } from '../../core/plugin';
import { toInternalRoot, toPublicRoot } from '../../core/public-root';
import {
  getActiveEditorTransaction,
  getEditorDocumentRoots,
  getEditorReadDepth,
  getNodeTargetRoot,
  getSetSite,
  setSpeculativeTransactionSelection,
} from '../../core/public-state';
import { captureSliceLanding } from '../../core/slice-landing';
import { createEditorViewRuntime } from '../../editor-runtime-view';
import { withLandingBlock } from '../../editor/insert-default-child';
import {
  above as editorAbove,
  type AnyEditor,
  getSelection as getEditorSelection,
  isInline as editorIsInline,
  void as editorVoid,
} from '../../interfaces/editor';
import {
  clearDOMClipboardFormatKey,
  DEFAULT_CLIPBOARD_FORMAT_KEY,
  getDOMClipboardFormatKey,
  setDOMClipboardFormatKey,
} from '../../internal/clipboard-format-key';
import { failInvariant } from '../../internal/fail-invariant';
import {
  type DOMNode,
  type DOMRange,
  getPlainText,
  readClipboardCut,
  readClipboardFragmentPayload,
  isDOMElement,
  isDOMText,
  writeClipboardCut,
} from '../utils/dom';
import { resolveLastEditorWindow } from '../utils/weak-maps';
import {
  createDataTransferTransactionSpec,
  recordDataTransferOutcome,
  REFUSED_DATA_TRANSFER_DIAGNOSTIC,
  sliceAddsContent,
  writeDataTransferFragment,
} from './data-transfer-format';
import type { DOMCoverageBoundary, DOMCoverageSession } from './dom-coverage';
import { DOMEditor } from './dom-editor';
import { PLITE_STRING_SELECTOR } from './dom-geometry';
import {
  findEditorDOMRootRuntime,
  resolveDOMReach,
  resolveMountedViewForRoot,
} from './dom-root-runtime';
import { isEditorRoot, isFlowHost, TEXT_HOST } from './dom-text-freshness';

export {
  clearDOMClipboardFormatKey,
  getDOMClipboardFormatKey,
  setDOMClipboardFormatKey,
};

const PLITE_FRAGMENT_ATTRIBUTE_RE = /\bdata-editor-fragment\s*=/i;
const OPENING_HTML_TAG_RE = /<[A-Za-z][^<>]*?>/;
const PLITE_FRAGMENT_FORMAT_ATTRIBUTE = 'data-editor-fragment-format';

/** Semantic commands that own DOM clipboard ingress. */
export const domCommands = Object.freeze({
  insertData: defineCommand<DataTransfer>('dom.insertData', {
    locate: false,
    build: ({ input, state }) => {
      const editor = getActiveCommandEditor();

      return getInstalledPlugin(editor, 'dom')
        ? withLandingBlock(editor, state, (current) =>
            createDOMDataTransactionSpec(editor, input, current)
          )
        : false;
    },
  }),
});

registerImplicitTargetCommand(domCommands.insertData, undefined, {
  crossingPolicy: 'cancel',
});

export type ClipboardSliceRead<V extends Value = Value> =
  | Readonly<{ kind: 'absent' }>
  | Readonly<{ kind: 'invalid'; source: 'html' | 'mime' }>
  | Readonly<{ kind: 'slice'; slice: ContentSliceValue<V> }>;

export type ClipboardSliceWrite<V extends Value = Value> = Readonly<{
  formats?: Readonly<Record<string, string>>;
  slice: ContentSliceValue<V>;
}>;

const stripRenderOnlyLeafWrappers = (root: ParentNode, ui: Set<DOMNode>) => {
  const candidates = Array.from(
    root.querySelectorAll(
      '[data-editor-leaf] span:not([data-editor-string]):not([data-editor-zero-width])'
    )
  );

  candidates.forEach((candidate) => {
    if (candidate.closest('[data-editor-leaf]')) {
      const children = Array.from(candidate.childNodes);

      if (ui.has(candidate)) children.forEach((child) => ui.add(child));
      candidate.replaceWith(...children);
    }
  });
};

const escapeHtmlText = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

const escapeHtmlAttribute = (text: string) =>
  escapeHtmlText(text).replaceAll('"', '&quot;');

const attachFragmentMetadataToHtml = (
  html: string,
  encoded: string,
  clipboardFormatKey: string
) => {
  const escapedEncoded = escapeHtmlAttribute(encoded);
  const escapedFormatKey = escapeHtmlAttribute(clipboardFormatKey);
  const attributes = ` data-editor-fragment="${escapedEncoded}" ${PLITE_FRAGMENT_FORMAT_ATTRIBUTE}="${escapedFormatKey}"`;

  if (
    html.includes(`data-editor-fragment="${escapedEncoded}"`) &&
    html.includes(`${PLITE_FRAGMENT_FORMAT_ATTRIBUTE}="${escapedFormatKey}"`)
  ) {
    return html;
  }

  if (PLITE_FRAGMENT_ATTRIBUTE_RE.test(html)) {
    return `<span${attributes}>${html}</span>`;
  }

  const openingTag = OPENING_HTML_TAG_RE.exec(html);

  if (!openingTag) return `<span${attributes}>${html}</span>`;

  const tag = openingTag[0];
  const insertionOffset = tag.endsWith('/>') ? tag.length - 2 : tag.length - 1;
  const markedTag = `${tag.slice(0, insertionOffset)}${attributes}${tag.slice(
    insertionOffset
  )}`;

  return `${html.slice(0, openingTag.index)}${markedTag}${html.slice(
    openingTag.index + tag.length
  )}`;
};

const preserveFragmentMetadataInTransferHtml = (
  data: Pick<DataTransfer, 'getData' | 'setData'>,
  encoded: string,
  clipboardFormatKey: string,
  writtenFormats: readonly string[]
) => {
  if (!writtenFormats.includes('text/html')) return;

  data.setData(
    'text/html',
    attachFragmentMetadataToHtml(
      data.getData('text/html'),
      encoded,
      clipboardFormatKey
    )
  );
};

const getFragmentLines = (nodes: readonly Descendant[]): string[] =>
  nodes.some((node) => PliteNode.isText(node))
    ? [nodes.map((node) => PliteNode.string(node)).join('')]
    : nodes.flatMap((node) =>
        PliteNode.isElement(node) ? getFragmentLines(node.children) : []
      );

const getFragmentText = <V extends Value>(slice: ContentSliceValue<V>) =>
  getFragmentLines(slice.content).join('\n');

const joinSliceContent = (
  left: readonly Descendant[],
  right: readonly Descendant[],
  depth: number
): readonly Descendant[] => {
  if (depth === 0) return [...left, ...right];

  const before = left.at(-1);
  const after = right[0];

  if (
    !before ||
    !after ||
    !PliteNode.isElement(before) ||
    !PliteNode.isElement(after)
  ) {
    throw new Error('Clipboard slices lost their shared element context.');
  }

  return [
    ...left.slice(0, -1),
    {
      ...before,
      children: joinSliceContent(before.children, after.children, depth - 1),
    },
    ...right.slice(1),
  ];
};

const joinSlices = <V extends Value>(
  parts: ReadonlyArray<{
    range: Range;
    slice: ContentSliceValue<V>;
  }>
): ContentSliceValue<V> => {
  const [first, ...rest] = parts;

  if (!first) return ContentSlice.empty;

  let previousRange = first.range;

  return rest.reduce<ContentSliceValue<V>>((result, part) => {
    const { slice } = part;
    const roots = { ...result.roots, ...slice.roots };
    const [, previousEnd] = RangeApi.edges(previousRange);
    const [nextStart] = RangeApi.edges(part.range);
    const sharedDepth = Math.min(
      result.openEnd,
      slice.openStart,
      PathApi.common(previousEnd.path, nextStart.path).length
    );

    previousRange = part.range;

    return ContentSlice.fromJSON<V>({
      content: joinSliceContent(result.content, slice.content, sharedDepth),
      openEnd: slice.openEnd,
      openStart: result.openStart,
      ...(Object.keys(roots).length > 0 ? { roots } : {}),
    });
  }, first.slice);
};

const laterPoint = (left: Point, right: Point) =>
  PointApi.isAfter(left, right) ? left : right;

const earlierPoint = (left: Point, right: Point) =>
  PointApi.isBefore(left, right) ? left : right;

const getModelSliceWithoutExcludedBoundaries = <V extends Value>(
  editor: DOMEditor<V>,
  range: Range,
  boundaries: readonly DOMCoverageBoundary[]
) => {
  const [selectionStart, selectionEnd] = RangeApi.edges(range);
  const exclusions = boundaries
    .filter((boundary) => boundary.copyPolicy === 'exclude')
    .flatMap((boundary) => boundary.coveredPathRanges)
    .flatMap(({ anchor, focus }) => {
      const startPath = PathApi.isBefore(anchor, focus) ? anchor : focus;
      const endPath = PathApi.isBefore(anchor, focus) ? focus : anchor;
      const start =
        editor.read.points.before(startPath) ??
        editor.read.points.start(startPath);
      const after = editor.read.points.after(endPath);
      const end = after ?? editor.read.points.end(endPath);

      return start && end ? [{ end, start }] : [];
    })
    .map(({ end, start }) => ({
      end: earlierPoint(end, selectionEnd),
      start: laterPoint(start, selectionStart),
    }))
    .filter(({ end, start }) => PointApi.isBefore(start, end))
    .sort((left, right) => PointApi.compare(left.start, right.start));
  const allowed: Range[] = [];
  let cursor = selectionStart;

  exclusions.forEach((exclusion) => {
    if (PointApi.isAfter(exclusion.start, cursor)) {
      allowed.push({ anchor: cursor, focus: exclusion.start });
    }
    if (PointApi.isAfter(exclusion.end, cursor)) {
      cursor = exclusion.end;
    }
  });
  if (PointApi.isBefore(cursor, selectionEnd)) {
    allowed.push({ anchor: cursor, focus: selectionEnd });
  }

  return joinSlices(
    allowed.map((allowedRange) => ({
      range: allowedRange,
      slice: editor.read.slice.export({ at: allowedRange }),
    }))
  );
};

/** HTML payload for a serialized Plite fragment. */
type DOMFragmentDataHtml =
  | ((context: {
      clipboardFormatKey: string;
      encoded: string;
      text: string;
    }) => string)
  | string;

/** Payload written to browser clipboard data for a Plite fragment. */
export type DOMFragmentDataPayload<V extends Value = Value> = {
  clipboardFormatKey?: string;
  html: DOMFragmentDataHtml;
  slice: ContentSliceValue<V>;
  text?: string;
  window?: Pick<Window, 'btoa'>;
};

const DOM_FRAGMENT_DATA_VERSION = 1;

const stringifyDOMFragmentData = <V extends Value>(
  slice: ContentSliceValue<V>
) => {
  const nodes = new WeakSet<object>();
  const pending: Descendant[] = [...slice.content];

  for (const children of Object.values(slice.roots ?? {})) {
    pending.push(...children);
  }

  while (pending.length > 0) {
    const node = pending.pop() ?? failInvariant('Expected value to be defined');

    nodes.add(node);

    if (PliteNode.isElement(node)) {
      pending.push(...node.children);
    }
  }

  return JSON.stringify(
    { slice, version: DOM_FRAGMENT_DATA_VERSION },
    (_key, value: unknown) => {
      if (typeof value !== 'object' || value === null || !nodes.has(value)) {
        return value;
      }

      if (PliteNode.isText(value)) {
        const { text, ...props } = value;

        return { ...props, text };
      }

      if (!PliteNode.isElement(value)) return value;

      const { children, ...props } = value;

      return { ...props, children };
    }
  );
};

const encodeDOMFragmentData = <V extends Value>(
  slice: ContentSliceValue<V>,
  window?: Pick<Window, 'btoa'>
) => {
  const string = stringifyDOMFragmentData(slice);
  const btoa = window?.btoa ?? globalThis.btoa;

  return btoa(encodeURIComponent(string));
};

/** Write Plite fragment MIME, HTML, and plain-text clipboard payloads. */
export const writeDOMFragmentData = <V extends Value>(
  data: Pick<DataTransfer, 'setData'>,
  {
    clipboardFormatKey = DEFAULT_CLIPBOARD_FORMAT_KEY,
    html,
    slice,
    text,
    window,
  }: DOMFragmentDataPayload<V>
) => {
  const sourceSlice = ContentSlice.fromJSON<V>(slice);
  const sourceText = text ?? getFragmentText(sourceSlice);
  const encoded = encodeDOMFragmentData(sourceSlice, window);
  const htmlPayload =
    typeof html === 'function'
      ? html({ clipboardFormatKey, encoded, text: sourceText })
      : html;

  data.setData(`application/${clipboardFormatKey}`, encoded);
  data.setData('text/plain', sourceText);
  data.setData(
    'text/html',
    htmlPayload.length > 0
      ? attachFragmentMetadataToHtml(htmlPayload, encoded, clipboardFormatKey)
      : htmlPayload
  );

  return encoded;
};

/** Write one exact Plite slice plus every configured host representation. */
export const writeDOMDataTransferFragment = <V extends Value>(
  editor: DOMEditor<V>,
  data: Pick<DataTransfer, 'getData' | 'setData'>,
  payload: DOMFragmentDataPayload<V>,
  options: Readonly<{ explicitFormats?: readonly string[] }> = {}
) => {
  const clipboardFormatKey =
    payload.clipboardFormatKey ?? getDOMClipboardFormatKey(editor);
  const encoded = writeDOMFragmentData(data, {
    ...payload,
    clipboardFormatKey,
    window: payload.window ?? resolveLastEditorWindow(editor) ?? undefined,
  });

  const { explicitFormats } = options;
  const writtenFormats = writeDataTransferFragment(
    editor,
    {
      setData: (format, value) => {
        data.setData(format, value);
      },
    },
    payload.slice,
    { excludeMimeTypes: explicitFormats }
  );
  preserveFragmentMetadataInTransferHtml(
    data,
    encoded,
    clipboardFormatKey,
    writtenFormats
  );

  return encoded;
};

const decodeClipboardSlice = <V extends Value>(
  fragment: string,
  window?: Pick<Window, 'atob'>
): ContentSliceValue<V> | null => {
  try {
    const decoded = decodeURIComponent(
      (window?.atob ?? globalThis.atob)(fragment)
    );
    const parsed: unknown = JSON.parse(decoded);

    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return null;
    }

    const envelope = parsed as Record<string, unknown>;
    const keys = Object.keys(envelope).sort();

    if (
      keys.length !== 2 ||
      keys[0] !== 'slice' ||
      keys[1] !== 'version' ||
      envelope.version !== DOM_FRAGMENT_DATA_VERSION
    ) {
      return null;
    }

    return ContentSlice.fromJSON<V>(envelope.slice);
  } catch {
    return null;
  }
};

const writeModelBackedRangeData = <V extends Value>(
  editor: DOMEditor<V>,
  data: Pick<DataTransfer, 'getData' | 'setData'>,
  clipboardFormatKey: string,
  range: GridCellSelection | NodeSelection | Range,
  slice = editor.read.slice.export({ at: range })
) => {
  writeDOMDataTransferFragment(editor, data, {
    clipboardFormatKey,
    html: ({ clipboardFormatKey: innerClipboardFormatKey, encoded, text }) => {
      const attributes = `data-editor-fragment="${encoded}" ${PLITE_FRAGMENT_FORMAT_ATTRIBUTE}="${escapeHtmlAttribute(
        innerClipboardFormatKey
      )}"`;
      const lines = text.split('\n');

      return lines.length === 1
        ? `<span ${attributes}>${escapeHtmlText(text)}</span>`
        : `<div ${attributes}>${lines
            .map((line) => `<div>${line ? escapeHtmlText(line) : '<br>'}</div>`)
            .join('')}</div>`;
    },
    slice,
  });
};

const LINE_BREAK_ZERO_WIDTH = 'n';

type CopyScope = 'structure' | 'text';

type CopyStep =
  | Readonly<{ kind: 'drop' | 'keep' }>
  | Readonly<{ host: boolean; kind: 'enter'; scope: CopyScope }>;

const DROP: CopyStep = { kind: 'drop' };
const KEEP: CopyStep = { kind: 'keep' };
const ENTER_ELEMENT_HOST: CopyStep = {
  host: true,
  kind: 'enter',
  scope: 'structure',
};
const ENTER_STRUCTURE: CopyStep = {
  host: false,
  kind: 'enter',
  scope: 'structure',
};
const ENTER_TEXT_HOST: CopyStep = { host: true, kind: 'enter', scope: 'text' };
const ENTER_TEXT: CopyStep = { host: false, kind: 'enter', scope: 'text' };

const stepInto = (element: Element, scope: CopyScope): CopyStep => {
  if (isEditorRoot(element)) return DROP;
  if (scope === 'text') {
    return element.matches(PLITE_STRING_SELECTOR) ? KEEP : ENTER_TEXT;
  }
  if (element.getAttribute('data-editor-node') === 'element') {
    return element.hasAttribute('data-editor-void') ? KEEP : ENTER_ELEMENT_HOST;
  }
  if (element.matches(TEXT_HOST)) {
    return isFlowHost(element) ? KEEP : ENTER_TEXT_HOST;
  }

  return element.hasAttribute('data-editor-external-text')
    ? KEEP
    : ENTER_STRUCTURE;
};

const readCopyScope = (node: DOMNode): CopyScope | null => {
  const chain: Element[] = [];

  for (
    let element = isDOMElement(node) ? node : node.parentElement;
    element;
    element = element.parentElement
  ) {
    if (isEditorRoot(element)) {
      let scope: CopyScope = 'structure';

      for (let index = chain.length - 1; index >= 0; index--) {
        const step = stepInto(chain[index], scope);

        if (step.kind !== 'enter') return null;
        ({ scope } = step);
      }

      return scope;
    }
    chain.push(element);
  }

  return null;
};

const holdsContent = (
  element: Element,
  scope: CopyScope,
  ui: Set<DOMNode>
): boolean => {
  const step = stepInto(element, scope);

  if (step.kind !== 'enter') return step.kind === 'keep';

  return markChildUI(element, step.scope, step.host, ui);
};

const reachesSetRootCanvas = <V extends Value>(
  editor: DOMEditor<V>,
  range: Range
) => {
  const { schema } = getSetSite(editor);

  return (
    schema.declaresSetRoots() &&
    editor.read((state) =>
      state.nodes.some({
        at: range,
        match: (node) =>
          PliteNode.isElement(node) && schema.holdsSetRoot(node.type),
        voids: true,
      })
    )
  );
};

const markChildUI = (
  parent: ParentNode,
  scope: CopyScope,
  isHost: boolean,
  ui: Set<DOMNode>
) => {
  const drops: ChildNode[] = [];
  let holds = false;

  Array.from(parent.childNodes).forEach((child) => {
    if (isDOMElement(child) && holdsContent(child, scope, ui)) {
      holds = true;
    } else {
      drops.push(child);
    }
  });

  if (!holds && !isHost) return false;

  drops.forEach((child) => ui.add(child));
  return true;
};

const cloneWithWholeVoidEdges = (
  domRange: DOMRange,
  startVoid: DOMNode | null,
  endVoid: DOMNode | null
) => {
  const range = domRange.cloneRange();

  if (startVoid) range.setStartBefore(startVoid);
  if (endVoid) range.setEndAfter(endVoid);

  return {
    contents: range.cloneContents(),
    scope: readCopyScope(range.commonAncestorContainer),
  };
};

const markUI = (root: Element, scope: CopyScope | null) => {
  const ui = new Set<DOMNode>();

  if (scope) markChildUI(root, scope, true, ui);

  return ui;
};

const replaceZeroWidthSentinels = (root: ParentNode) => {
  root.querySelectorAll('[data-editor-zero-width]').forEach((zw) => {
    zw.textContent = '';

    if (zw.getAttribute('data-editor-zero-width') === LINE_BREAK_ZERO_WIDTH) {
      zw.append(zw.ownerDocument.createElement('br'));
    }
  });
};

const TRAILING_STRING = '[data-editor-string][data-editor-length]';

const stripRenderOnlyTrailingNewlines = (
  root: ParentNode,
  domRange: DOMRange
) => {
  const strings = Array.from(root.querySelectorAll(TRAILING_STRING));
  const { endContainer } = domRange;

  if (
    isDOMText(endContainer) &&
    endContainer.parentElement?.closest(TRAILING_STRING)
  ) {
    strings.pop();
  }
  strings.forEach((string) => {
    const text = string.lastChild;

    if (isDOMText(text) && text.nodeValue?.endsWith('\n')) {
      text.nodeValue = text.nodeValue.slice(0, -1);
    }
  });
};

const PAINTED_ATTRIBUTE_RE =
  /^(?:aria-|data-|on)|^(?:class|contenteditable|draggable|id|role|spellcheck|tabindex)$/;

/**
 * Remove what the page paints for its view from a DOM copy of editor content
 * before it becomes `text/html`: editor markers, decoration and app state
 * attributes, classes, ids, form controls, `aria-hidden` elements such as icons
 * and carets, and the style a decoration paints on the text. A button keeps
 * its label, and links, images, table spans and other inline styles stay.
 */
export const cleanDOMClipboardContents = (root: ParentNode) => {
  root
    .querySelectorAll(
      '[aria-hidden="true"], [data-editor-page-gap-row="true"], input, select, textarea'
    )
    .forEach((chrome) => chrome.remove());
  root
    .querySelectorAll('button')
    .forEach((button) => button.replaceWith(...Array.from(button.childNodes)));
  root
    .querySelectorAll(PLITE_STRING_SELECTOR)
    .forEach((string) => string.removeAttribute('style'));
  root.querySelectorAll('*').forEach((element) => {
    Array.from(element.attributes).forEach(({ name }) => {
      if (PAINTED_ATTRIBUTE_RE.test(name)) element.removeAttribute(name);
    });
  });
};

const getDefaultFragmentAttach = (contents: ParentNode) => {
  let attach: ChildNode | null = contents.childNodes[0] ?? null;

  contents.childNodes.forEach((node) => {
    if (node.textContent && node.textContent.trim() !== '') {
      attach = node;
    }
  });

  return attach;
};

export const writeDOMSelectionData = <V extends Value>(
  editor: DOMEditor<V>,
  data: Pick<DataTransfer, 'getData' | 'setData'>,
  part?: (
    editor: DOMEditor<V>,
    selection: Range
  ) => NodeSelection | Range | null
) => {
  const selection = getEditorSelection(editor);

  if (!selection) return undefined;

  const range =
    part && SelectionApi.isText(selection) ? part(editor, selection) : null;

  if (range) {
    return writeDOMRangeData(editor, data, range, {
      slice: editor.read.slice.export({ at: range }),
    });
  }
  const target = SelectionApi.isMultiRange(selection)
    ? selection.ranges[selection.primaryIndex]
    : selection;

  return writeDOMRangeData(editor, data, target, {
    slice: editor.read.slice.export(),
  });
};

/** Write clipboard payloads for one model range without changing selection. */
export const writeDOMRangeData = <V extends Value>(
  editor: DOMEditor<V>,
  data: Pick<DataTransfer, 'getData' | 'setData'>,
  range: GridCellSelection | NodeSelection | Range,
  options: Readonly<{
    coverage?: DOMCoverageSession;
    slice?: ContentSliceValue<V>;
  }> = {}
) => {
  const clipboardFormatKey = getDOMClipboardFormatKey(editor);

  if (SelectionApi.isNode(range) || SelectionApi.isGrid(range)) {
    writeModelBackedRangeData(
      editor,
      data,
      clipboardFormatKey,
      range,
      options.slice
    );
    return undefined;
  }

  const [start, end] = RangeApi.edges(range);
  const startVoid = editorVoid(editor, { at: start.path });
  const endVoid = editorVoid(editor, { at: end.path });

  if (RangeApi.isCollapsed(range) && !startVoid) {
    return undefined;
  }

  const domRuntime = findEditorDOMRootRuntime(editor);
  const coverage = options.coverage ?? domRuntime?.domCoverage;
  const coveredBoundaries = coverage?.getBoundariesForRange(range) ?? [];
  const hasPolicyBoundaries = coveredBoundaries.length > 0;
  const hasReplacedRange = domRuntime?.hasReplacedRange(range) ?? false;

  if (hasPolicyBoundaries || hasReplacedRange) {
    const slice = getModelSliceWithoutExcludedBoundaries(
      editor,
      range,
      coveredBoundaries
    );

    writeModelBackedRangeData(editor, data, clipboardFormatKey, range, slice);
    return undefined;
  }

  // Clone the range so the encoded fragment can be recovered from HTML paste.
  const domRange = DOMEditor.resolveRawDOMRange(editor, range);

  if (!domRange || reachesSetRootCanvas(editor, range)) {
    writeModelBackedRangeData(
      editor,
      data,
      clipboardFormatKey,
      range,
      options.slice
    );
    return undefined;
  }
  const { contents, scope } = cloneWithWholeVoidEdges(
    domRange,
    startVoid ? DOMEditor.resolveDOMNode(editor, startVoid[0]) : null,
    endVoid ? DOMEditor.resolveDOMNode(editor, endVoid[0]) : null
  );

  if (contents.querySelector('[data-editor-decoration-replace]')) {
    const slice = getModelSliceWithoutExcludedBoundaries(
      editor,
      range,
      coveredBoundaries
    );

    writeModelBackedRangeData(editor, data, clipboardFormatKey, range, slice);
    return undefined;
  }

  for (const widgetHost of contents.querySelectorAll(
    '[data-editor-decoration-widget]'
  )) {
    widgetHost.remove();
  }

  stripRenderOnlyTrailingNewlines(contents, domRange);

  const voidAttach = startVoid
    ? (contents.querySelector('[data-editor-spacer]') ??
      contents.querySelector(
        '[data-editor-node="element"], [data-editor-node="text"], [data-editor-string], [data-editor-zero-width]'
      ))
    : null;

  replaceZeroWidthSentinels(contents);

  const div = contents.ownerDocument.createElement('div');

  div.appendChild(contents);
  div.setAttribute('hidden', 'true');
  div.ownerDocument.body.appendChild(div);

  const ui = markUI(div, scope);

  stripRenderOnlyLeafWrappers(div, ui);

  const text = getPlainText(div, ui);

  cleanDOMClipboardContents(div);
  let attach = voidAttach ?? getDefaultFragmentAttach(div);

  // Set a `data-editor-fragment` attribute on a non-empty node, so it shows up
  // in the HTML, and can be used for intra-Plite pasting. If it's a text
  // node, wrap it in a `<span>` so we have something to set an attribute on.
  if (isDOMText(attach)) {
    const span = attach.ownerDocument.createElement('span');
    // COMPAT: In Chrome and Safari, if we don't add the `white-space` style
    // then leading and trailing spaces will be ignored. (2017/09/21)
    span.style.whiteSpace = 'pre';
    attach.replaceWith(span);
    span.appendChild(attach);
    attach = span;
  }

  let attachElement: Element;

  if (isDOMElement(attach)) {
    attachElement = attach;
  } else {
    const span = div.ownerDocument.createElement('span');

    if (attach) {
      span.appendChild(attach);
    }

    div.appendChild(span);
    attachElement = span;
  }

  writeDOMDataTransferFragment(editor, data, {
    clipboardFormatKey,
    html: ({ encoded }) => {
      attachElement.setAttribute('data-editor-fragment', encoded);
      attachElement.setAttribute(
        PLITE_FRAGMENT_FORMAT_ATTRIBUTE,
        clipboardFormatKey
      );

      return div.innerHTML;
    },
    text,
    slice: options.slice ?? editor.read.slice.export({ at: range }),
  });
  div.remove();
  return data;
};

export const insertDOMData = <V extends Value>(
  editor: DOMEditor<V>,
  data: DataTransfer
): boolean | undefined =>
  dispatchPaste(
    editor,
    () => readClipboardCut(data),
    () =>
      landPaste(editor, () =>
        dispatchCommand(editor, domCommands.insertData, data)
      )
  );

const isPlainTextPasteTarget = <V extends Value>(
  state: EditorStateView<V, any>
) => {
  const selection = state.selection();

  if (!selection || state.selection.nodes().length > 0) {
    return false;
  }

  const startBlock = state.nodes.block({ at: RangeApi.start(selection) });

  if (!startBlock) return false;

  const endBlock = RangeApi.isCollapsed(selection)
    ? startBlock
    : state.nodes.block({ at: RangeApi.end(selection) });

  return (
    !!endBlock &&
    PathApi.equals(startBlock[1], endBlock[1]) &&
    state.schema.getElementSlicePolicy(startBlock[0]).plainText
  );
};

const createDOMDataTransactionSpec = <V extends Value>(
  editor: Editor<V, any>,
  data: DataTransfer,
  state: EditorStateView<V, any>
) => {
  const slice = readDOMFragmentData(editor as DOMEditor<V>, data);

  if (!slice) {
    if (isPlainTextPasteTarget(state)) {
      const plainText = data.getData('text/plain');
      const html = data.getData('text/html');

      if (plainText && plainText !== html) {
        const landing = captureSliceLanding(
          editor,
          () =>
            evaluateCommandWithState(
              editor,
              editorCommands.replaceSlice,
              state,
              { slice: ContentSlice.closed([{ text: plainText }]) }
            ).result
        );

        if (landing.result === false) {
          return recordDataTransferOutcome(editor, false, {
            diagnostics: Object.freeze([REFUSED_DATA_TRANSFER_DIAGNOSTIC]),
          });
        }

        return recordDataTransferOutcome(editor, landing.result, {
          leftOut: landing.lossy,
        });
      }
    }

    return createDataTransferTransactionSpec(editor, data, { state });
  }
  if (slice.content.length === 0) {
    return recordDataTransferOutcome(editor, false);
  }

  const landing = captureSliceLanding(
    editor,
    () =>
      evaluateCommandWithState(editor, editorCommands.replaceSlice, state, {
        slice,
      }).result
  );

  if (landing.result !== false) {
    return recordDataTransferOutcome(editor, landing.result, {
      leftOut: landing.lossy,
    });
  }

  return createDataTransferTransactionSpec(editor, data, {
    state,
    ...(sliceAddsContent(editor, slice)
      ? { refusedMimeType: `application/${getDOMClipboardFormatKey(editor)}` }
      : {}),
  });
};

export const readDOMFragmentData = <V extends Value>(
  editor: DOMEditor<V>,
  data: Pick<DataTransfer, 'getData'> & Partial<Pick<DataTransfer, 'types'>>,
  clipboardFormatKey = getDOMClipboardFormatKey(editor)
): ContentSliceValue<V> | null => {
  const fragment = readClipboardFragmentPayload(data, clipboardFormatKey);

  if (fragment?.value) {
    const slice = decodeClipboardSlice<V>(
      fragment.value,
      resolveLastEditorWindow(editor) ?? undefined
    );

    return slice ? importContentSlice(editor, slice) : null;
  }

  return null;
};

/** Read an exact Plite clipboard envelope without weakening malformed claims. */
export const readDOMClipboardSlice = <V extends Value>(
  editor: DOMEditor<V>,
  data: Pick<DataTransfer, 'getData' | 'types'>
): ClipboardSliceRead<V> => {
  const clipboardFormatKey = getDOMClipboardFormatKey(editor);
  const payload = readClipboardFragmentPayload(data, clipboardFormatKey);

  if (!payload) return Object.freeze({ kind: 'absent' });
  const decoded = payload.value
    ? decodeClipboardSlice<V>(
        payload.value,
        resolveLastEditorWindow(editor) ?? undefined
      )
    : null;
  const slice = decoded ? importContentSlice(editor, decoded) : null;

  return slice
    ? Object.freeze({ kind: 'slice', slice })
    : Object.freeze({ kind: 'invalid', source: payload.source });
};

/** Write one exact Plite slice plus optional DataTransfer formats. */
export const writeDOMClipboardSlice = <V extends Value>(
  editor: DOMEditor<V>,
  data: Pick<DataTransfer, 'getData' | 'setData'>,
  { formats = {}, slice }: ClipboardSliceWrite<V>
) => {
  const {
    'text/html': html = '',
    'text/plain': text,
    ...extraFormats
  } = formats;

  writeDOMDataTransferFragment(
    editor,
    data,
    { html, slice, text },
    { explicitFormats: Object.keys(formats) }
  );
  Object.entries(extraFormats).forEach(([format, value]) => {
    data.setData(format, value);
  });
};

const generateClipboardCutId = () =>
  // randomUUID exists only on secure origins; getRandomValues everywhere.
  Array.from(crypto.getRandomValues(new Uint32Array(4)), (part) =>
    part.toString(36)
  ).join('');

export const cutWithAnchors = <T>(
  editor: AnyEditor,
  data: Pick<DataTransfer, 'getData' | 'setData'>,
  source: NodeSelection | Range,
  cut: (tx: EditorUpdateTransaction) => T,
  options?: Readonly<{ id?: string }>
): T | undefined => {
  const owner = getEditorRuntimeOwner(editor);
  const version = editor.read((state) => state.lastCommit()?.version);
  const root = toInternalRoot(
    SelectionApi.isNode(source) ? source.root : source.anchor.root
  );
  const done = editor.update((tx) => {
    const moved = collectMovedAnchors(owner, root, source, { cut: true });

    return { moved, result: cut(tx) };
  });
  const commit = editor.read((state) => state.lastCommit());

  if (done?.moved && commit && commit.version !== version) {
    const id = options?.id ?? generateClipboardCutId();

    if (armCutSession(owner, id, done.moved, commit.changes) && !options?.id) {
      writeClipboardCut(data, id);
    }
  }

  return done?.result;
};

const pruneNestedPaths = (paths: readonly Path[]): Path[] => {
  const sorted = [...paths].sort(PathApi.compare);
  const pruned: Path[] = [];

  for (const path of sorted) {
    const previous = pruned.at(-1);

    if (
      previous &&
      (PathApi.equals(previous, path) || PathApi.isAncestor(previous, path))
    ) {
      continue;
    }
    pruned.push(path);
  }

  return pruned;
};

const hasExcludedCopyBoundary = <V extends Value>(
  view: DOMEditor<V>,
  source: NodeSelection | Range
): boolean => {
  const coverage = findEditorDOMRootRuntime(view)?.domCoverage;

  if (!coverage) return false;
  if (RangeApi.isRange(source)) {
    return coverage
      .getBoundariesForRange(source)
      .some((boundary) => boundary.copyPolicy === 'exclude');
  }

  for (const path of source.paths) {
    const range = view.read.ranges.get(path);

    if (
      range &&
      coverage
        .getBoundariesForRange(range)
        .some((boundary) => boundary.copyPolicy === 'exclude')
    ) {
      return true;
    }
  }

  return false;
};

const resolveCutTarget = <V extends Value>(
  editor: DOMEditor<V>,
  at?: readonly NodeKey[] | NodeSelection | Range
): Readonly<{
  source: NodeSelection | Range;
  view: DOMEditor<V>;
}> | null => {
  const editorRoot = getEditorRuntimeRoot(editor);
  const viewForRoot = (root: string): DOMEditor<V> =>
    root === editorRoot
      ? editor
      : ((resolveMountedViewForRoot(editor, root) as DOMEditor<V> | null) ??
        (createEditorViewRuntime(
          editor,
          toPublicRoot(root) === undefined ? {} : { root: toPublicRoot(root) }
        ) as DOMEditor<V>));

  const finalize = (
    view: DOMEditor<V>,
    source: NodeSelection | Range
  ): Readonly<{ source: NodeSelection | Range; view: DOMEditor<V> }> | null =>
    hasExcludedCopyBoundary(view, source) ? null : { source, view };

  if (Array.isArray(at)) {
    if (at.length === 0) return null;

    let targetRoot: string | null = null;
    const paths: Path[] = [];

    for (const key of at) {
      const entry = editor.read.nodes.get(key);

      if (!entry || entry[1].length === 0) return null;

      const root = getNodeTargetRoot(editor, key) ?? editorRoot;

      if (targetRoot === null) targetRoot = root;
      else if (targetRoot !== root) return null;

      paths.push(entry[1]);
    }

    const pruned = pruneNestedPaths(paths);

    if (pruned.length === 0 || targetRoot === null) return null;

    const publicRoot = toPublicRoot(targetRoot);
    const view = viewForRoot(targetRoot);

    return finalize(
      view,
      SelectionApi.nodes(pruned as [Path, ...Path[]], {
        mode: 'block',
        ...(publicRoot ? { root: publicRoot } : {}),
      })
    );
  }

  if (at === undefined) {
    const selectedNodes = editor.read.selection.nodes();

    if (selectedNodes.length > 0) {
      const pruned = pruneNestedPaths(selectedNodes.map(([, path]) => path));

      if (pruned.length === 0 || pruned.some((path) => path.length === 0)) {
        return null;
      }

      const selection = editor.read.selection();
      const targetRoot = toInternalRoot(
        (selection && SelectionApi.root(selection)) ?? editor.read.view.root()
      );
      const publicRoot = toPublicRoot(targetRoot);
      const view = viewForRoot(targetRoot);
      const mode = editor.read.selection.nodeMode() ?? 'block';

      return finalize(
        view,
        SelectionApi.nodes(pruned as [Path, ...Path[]], {
          mode,
          ...(publicRoot ? { root: publicRoot } : {}),
        })
      );
    }
  }

  const raw = at ?? editor.read.selection();

  if (!raw) return null;

  if (SelectionApi.isNode(raw)) {
    const pruned = pruneNestedPaths(raw.paths);

    if (pruned.length === 0) return null;

    const targetRoot = toInternalRoot(raw.root ?? editor.read.view.root());
    const view = viewForRoot(targetRoot);

    if (
      pruned.some((path) => path.length === 0 || !view.read.nodes.get(path))
    ) {
      return null;
    }

    const publicRoot = toPublicRoot(targetRoot);

    return finalize(
      view,
      SelectionApi.nodes(pruned as [Path, ...Path[]], {
        mode: raw.mode,
        ...(publicRoot ? { root: publicRoot } : {}),
      })
    );
  }

  if (RangeApi.isRange(raw)) {
    const anchorRoot = toInternalRoot(
      raw.anchor.root ?? editor.read.view.root()
    );
    const focusRoot = toInternalRoot(raw.focus.root ?? editor.read.view.root());

    if (anchorRoot !== focusRoot) return null;

    const view = viewForRoot(anchorRoot);
    const [start] = RangeApi.edges(raw);
    const startVoid = editorVoid(view, { at: start.path });

    if (RangeApi.isCollapsed(raw) && !startVoid) return null;

    const resolved = resolveFragmentDeletedRange(view, raw);

    if (!resolved) return null;

    return finalize(view, resolved);
  }

  return null;
};

const sameDocumentRoots = (
  before: Readonly<Record<string, readonly Descendant[]>>,
  after: Readonly<Record<string, readonly Descendant[]>>
) => {
  const keys = Object.keys(before);

  return (
    keys.length === Object.keys(after).length &&
    keys.every((key) => before[key] === after[key])
  );
};

const isCutSessionBlocked = (editor: AnyEditor) =>
  Boolean(getActiveEditorTransaction(editor)) ||
  getEditorReadDepth(getEditorRuntimeOwner(editor)) > 0 ||
  editor.read.view.isReadOnly() ||
  isAuthoredPreview(editor);

const isCutTargetViewBlocked = <V extends Value>(
  editor: DOMEditor<V>,
  view: DOMEditor<V>,
  targetRoot: string
) => {
  const mountedTargetView = resolveDOMReach(editor, { root: targetRoot });

  return (
    view.read.view.isReadOnly() ||
    isAuthoredPreview(view as AnyEditor) ||
    Boolean(
      mountedTargetView &&
      (mountedTargetView.read.view.isReadOnly() ||
        isAuthoredPreview(mountedTargetView))
    ) ||
    hasReadOnlyOwnerRoot(view as AnyEditor, targetRoot)
  );
};

export const findCollapsedCutVoidPath = (
  editor: AnyEditor,
  selection: Range
): Path | null => {
  if (!RangeApi.isCollapsed(selection)) return null;

  const voidEntry = editorVoid(editor, { at: selection.anchor.path });

  return voidEntry ? voidEntry[1] : null;
};

export const removeCollapsedCutVoid = (
  tx: EditorUpdateTransaction<any, any>,
  voidPath: Path
): boolean => {
  const previousPoint =
    voidPath.at(-1) === 0 ? null : tx.points.end(PathApi.previous(voidPath));
  const removed = tx.command(editorCommands.removeNodes, {
    options: { at: voidPath, voids: true },
  });

  if (!removed) return false;

  if (previousPoint) {
    tx.command(editorCommands.select, {
      target: {
        anchor: previousPoint,
        focus: previousPoint,
      },
    });
  }

  return true;
};

export const findCutInlineKey = (
  editor: AnyEditor,
  selection: Range
): NodeKey | null => {
  if (!RangeApi.isExpanded(selection)) return null;

  const inlineEntry = editorAbove(editor, {
    at: RangeApi.start(selection),
    match: (node) => PliteNode.isElement(node) && editorIsInline(editor, node),
  });

  return inlineEntry ? editor.key(inlineEntry[1]) : null;
};

export const removeEmptiedCutInline = (
  editor: AnyEditor,
  tx: EditorUpdateTransaction<any, any>,
  inlineKey: NodeKey | null
): Point | null => {
  if (!inlineKey) return null;

  const liveInline = tx.nodes.get(inlineKey);
  const inlineNode = liveInline?.[0];
  const inlineBeforePoint = liveInline ? tx.points.before(liveInline[1]) : null;

  if (
    !liveInline ||
    !inlineBeforePoint ||
    !inlineNode ||
    !PliteNode.isElement(inlineNode) ||
    !editorIsInline(editor, inlineNode) ||
    tx.schema.isVoid(inlineNode) ||
    PliteNode.string(inlineNode) !== ''
  ) {
    return null;
  }

  return tx.command(editorCommands.removeNodes, {
    options: { at: liveInline[1], voids: true },
  })
    ? inlineBeforePoint
    : null;
};

export const cutDOMClipboard = async <V extends Value>(
  editor: DOMEditor<V>,
  options?: Readonly<{ at?: readonly NodeKey[] | NodeSelection | Range }>
): Promise<boolean> => {
  if (isCutSessionBlocked(editor as AnyEditor)) return false;

  const target = resolveCutTarget(editor, options?.at);

  if (!target) return false;

  const { source: rawSource, view } = target;
  const viewDomRuntime = findEditorDOMRootRuntime(view);
  const source =
    RangeApi.isRange(rawSource) &&
    RangeApi.isExpanded(rawSource) &&
    viewDomRuntime
      ? viewDomRuntime.expandAtomicCutRange(rawSource)
      : rawSource;
  const targetRoot = getEditorRuntimeRoot(view);

  if (
    hasExcludedCopyBoundary(view, source) ||
    isCutTargetViewBlocked(editor, view, targetRoot) ||
    hasNonWritableAt(view as AnyEditor, source, { includeReadOnly: false })
  ) {
    return false;
  }

  const rootsBefore = getEditorDocumentRoots(view as AnyEditor);
  const payload = new Map<string, string>();
  const data: Pick<DataTransfer, 'getData' | 'setData'> = {
    getData: (format) => payload.get(format) ?? '',
    setData: (format, value) => {
      payload.set(format, value);
    },
  };

  writeDOMRangeData(view, data, source);

  const id = generateClipboardCutId();

  writeClipboardCut(data, id);

  const collapsedVoidPath = RangeApi.isRange(source)
    ? findCollapsedCutVoidPath(view as AnyEditor, source)
    : null;
  const html = data.getData('text/html');
  const text = data.getData('text/plain');

  if (!html && !text && !SelectionApi.isNode(source) && !collapsedVoidPath) {
    return false;
  }

  const targetWindow =
    resolveLastEditorWindow(view) ??
    resolveLastEditorWindow(editor) ??
    globalThis.window;
  const clipboard = targetWindow?.navigator?.clipboard;
  const ClipboardItemCtor =
    (
      targetWindow as
        | (Window & { ClipboardItem?: typeof ClipboardItem })
        | undefined
    )?.ClipboardItem ?? globalThis.ClipboardItem;

  if (!clipboard?.write || !ClipboardItemCtor) return false;

  const items: Record<string, Blob> = {
    'text/plain': new Blob([text], { type: 'text/plain' }),
  };

  if (html) {
    items['text/html'] = new Blob([html], { type: 'text/html' });
  }

  try {
    await clipboard.write([new ClipboardItemCtor(items)]);
  } catch {
    return false;
  }

  if (
    isCutSessionBlocked(editor as AnyEditor) ||
    isCutTargetViewBlocked(editor, view, targetRoot) ||
    !sameDocumentRoots(
      rootsBefore,
      getEditorDocumentRoots(view as AnyEditor)
    ) ||
    hasNonWritableAt(view as AnyEditor, source, { includeReadOnly: false })
  ) {
    return false;
  }

  const inlineKey = RangeApi.isRange(source)
    ? findCutInlineKey(view as AnyEditor, source)
    : null;

  const publicRoot = toPublicRoot(targetRoot);
  const cutTarget = collapsedVoidPath
    ? SelectionApi.nodes([collapsedVoidPath], {
        mode: 'object',
        ...(publicRoot ? { root: publicRoot } : {}),
      })
    : source;

  const commitVersionBeforeCut = view.read(
    (state) => state.lastCommit()?.version
  );

  const committed = cutWithAnchors(
    view as AnyEditor,
    data,
    cutTarget,
    (tx) => {
      if (collapsedVoidPath) {
        return removeCollapsedCutVoid(tx, collapsedVoidPath);
      }

      if (SelectionApi.isNode(source)) {
        if (
          !setSpeculativeTransactionSelection(view as AnyEditor, source, {
            requiresDocumentChange: true,
          })
        ) {
          return false;
        }

        return tx.command(editorCommands.delete, {
          direction: 'backward',
          unit: 'character',
        });
      }

      const deleted = tx.command(editorCommands.deleteSlice, {
        at: source,
        direction: 'backward',
      });

      if (!deleted) return false;

      const inlineBeforePoint = removeEmptiedCutInline(
        view as AnyEditor,
        tx,
        inlineKey
      );

      if (inlineBeforePoint) {
        tx.selection.set({
          anchor: inlineBeforePoint,
          focus: inlineBeforePoint,
        });
      }

      return true;
    },
    { id }
  );

  const lastCommit = view.read((state) => state.lastCommit());

  return (
    committed === true &&
    lastCommit !== null &&
    lastCommit.version !== commitVersionBeforeCut &&
    !lastCommit.changes.empty
  );
};
