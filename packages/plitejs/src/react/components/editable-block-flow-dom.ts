import {
  type Descendant,
  type Element as ElementNode,
  NodeApi,
  type NodeKey,
  type Path,
  type Text as TextNode,
} from '../..';
import { segmentText } from '../../core/text-display-segments';
import { markDOMSyncMutationTarget } from '../../dom/internal';
import {
  formatDOMStringText,
  isTrailingDisplayNewline,
  populateEmptyZeroWidthElement,
  resolveTextZeroWidthDisplay,
} from '../../dom/plugin/dom-text-display';
import type { useDecorationManager } from '../decoration-context';
import type {
  DecorationAttributes,
  DecorationSlice,
} from '../decoration-source';
import { getDOMTextSyncCapability } from '../dom-text-sync';
import type { EditableDOMRuntime } from '../editable/editable-dom-runtime';
import { readPathByNodeKey } from '../editable/runtime-live-state';
import { getTextBlockDirection } from '../editable/text-direction';
import type { useEditorContext } from '../hooks/use-editor-context';
import {
  type NativeNodeBinder,
  recordDrawnBlockDirection,
} from '../hooks/use-plite-node-ref';
import { clearNodeDecorationsFromElement } from '../node-decoration-host';
import type { NativeReactIslandRecord } from './editable-block-flow-islands';
import {
  type EditorDOMSpec,
  extractTextMarks,
  type NormalizedDOMElementSpec,
  type NormalizedDOMLeafSpec,
} from './editable-block-flow-spec';
import type {
  EditableTextFlowEntry,
  EditableTextFlowHostState,
} from './editable-text-flow';

const UNITLESS_STYLE_PROPS = new Set([
  'animationIterationCount',
  'columnCount',
  'columns',
  'flex',
  'flexGrow',
  'flexShrink',
  'fontWeight',
  'lineClamp',
  'lineHeight',
  'opacity',
  'order',
  'orphans',
  'scale',
  'tabSize',
  'widows',
  'zIndex',
  'zoom',
]);

export const EMPTY_DECORATION_SLICES: readonly DecorationSlice[] =
  Object.freeze([]);

export type BlockFlowRenderers = Readonly<{
  domSpec?: EditorDOMSpec<any>;
  onFallbackToReact: () => void;
  renderElement?: unknown;
  renderLeaf?: unknown;
  renderText?: unknown;
}>;

export const applyStyleObject = (
  element: HTMLElement,
  style: Readonly<Record<string, string | number | undefined>>
) => {
  for (const key of Object.keys(style)) {
    const value = style[key];

    if (value === undefined) continue;
    const cssValue =
      typeof value === 'number' && !UNITLESS_STYLE_PROPS.has(key)
        ? `${value}px`
        : String(value);

    if (key.startsWith('--')) {
      element.style.setProperty(key, cssValue);
    } else {
      (element.style as unknown as Record<string, string>)[key] = cssValue;
    }
  }
};

const applyDecorationAttributes = (
  element: HTMLElement,
  attributes: DecorationAttributes
) => {
  for (const key of Object.keys(attributes)) {
    const value = (attributes as Record<string, unknown>)[key];

    if (value === undefined || value === null || value === false) continue;
    if (key === 'className' && typeof value === 'string') {
      element.className = value;
    } else if (key === 'style' && typeof value === 'object') {
      applyStyleObject(
        element,
        value as Record<string, string | number | undefined>
      );
    } else if (
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
    ) {
      element.setAttribute(key, value === true ? '' : String(value));
    }
  }
};

export const applyElementSpec = (
  element: HTMLElement,
  spec: NormalizedDOMElementSpec
) => {
  if (spec.className) element.className = spec.className;
  if (spec.style) applyStyleObject(element, spec.style);
  if (spec.attrs) {
    for (const key of Object.keys(spec.attrs)) {
      element.setAttribute(key, spec.attrs[key]);
    }
  }
};

const patchDOMLayer = (
  element: HTMLElement,
  prevClassName: string | undefined,
  nextClassName: string | undefined,
  prevStyle: Readonly<Record<string, string | number | undefined>> | undefined,
  nextStyle: Readonly<Record<string, string | number | undefined>> | undefined,
  prevAttrs: Readonly<Record<string, string>> | undefined,
  nextAttrs: Readonly<Record<string, string>> | undefined
) => {
  if (prevClassName !== nextClassName) {
    if (nextClassName) {
      element.className = nextClassName;
    } else {
      element.removeAttribute('class');
    }
  }
  if (prevStyle) {
    for (const key of Object.keys(prevStyle)) {
      if (nextStyle && nextStyle[key] !== undefined) continue;
      if (key.startsWith('--')) {
        element.style.removeProperty(key);
      } else {
        (element.style as unknown as Record<string, string>)[key] = '';
      }
    }
  }
  if (nextStyle) {
    for (const key of Object.keys(nextStyle)) {
      const value = nextStyle[key];

      if (value === undefined || prevStyle?.[key] === value) continue;
      const cssValue =
        typeof value === 'number' && !UNITLESS_STYLE_PROPS.has(key)
          ? `${value}px`
          : String(value);

      if (key.startsWith('--')) {
        element.style.setProperty(key, cssValue);
      } else {
        (element.style as unknown as Record<string, string>)[key] = cssValue;
      }
    }
  }
  if (prevAttrs) {
    for (const key of Object.keys(prevAttrs)) {
      if (nextAttrs && key in nextAttrs) continue;
      element.removeAttribute(key);
    }
  }
  if (nextAttrs) {
    for (const key of Object.keys(nextAttrs)) {
      const value = nextAttrs[key];

      if (prevAttrs?.[key] !== value) {
        element.setAttribute(key, value);
      }
    }
  }
};

export const canPatchElementSpecInPlace = (
  prev: NormalizedDOMElementSpec,
  next: NormalizedDOMElementSpec
): boolean => {
  if (prev.tag !== next.tag) return false;
  const prevLen = prev.wrapperTags?.length ?? 0;
  const nextLen = next.wrapperTags?.length ?? 0;

  if (prevLen !== nextLen) return false;
  for (let i = 0; i < prevLen; i += 1) {
    if (prev.wrapperTags?.[i] !== next.wrapperTags?.[i]) return false;
  }

  return true;
};

export const patchElementSpecInPlace = (
  rec: NativeElementRecord,
  nextSpec: NormalizedDOMElementSpec,
  getNodeRenderedAttributes:
    | ((nodeKey: NodeKey) => Readonly<Record<string, unknown>> | null)
    | null
) => {
  const prevSpec = rec.spec;

  if (rec.appliedRenderedAttrs) {
    rec.appliedRenderedAttrs = syncElementRenderedAttributes(
      rec.dom,
      prevSpec,
      rec.appliedRenderedAttrs,
      null
    );
  }
  patchDOMLayer(
    rec.dom,
    prevSpec.className,
    nextSpec.className,
    prevSpec.style,
    nextSpec.style,
    prevSpec.attrs,
    nextSpec.attrs
  );
  const wrappers = rec.wrapperElements;

  if (wrappers) {
    for (let w = 0; w < wrappers.length; w += 1) {
      patchDOMLayer(
        wrappers[w],
        prevSpec.wrapperClassNames?.[w],
        nextSpec.wrapperClassNames?.[w],
        prevSpec.wrapperStyles?.[w],
        nextSpec.wrapperStyles?.[w],
        prevSpec.wrapperAttrs?.[w],
        nextSpec.wrapperAttrs?.[w]
      );
    }
  }
  rec.spec = nextSpec;
  if (getNodeRenderedAttributes) {
    const viewAttrs = getNodeRenderedAttributes(rec.nodeKey);

    if (viewAttrs) {
      rec.appliedRenderedAttrs = syncElementRenderedAttributes(
        rec.dom,
        nextSpec,
        null,
        viewAttrs
      );
    }
  }
};

export type AppliedRenderedAttrs = {
  attrNames: string[];
  hadClassName: boolean;
  styleKeys: string[];
};

export const syncElementRenderedAttributes = (
  element: HTMLElement,
  baseSpec: NormalizedDOMElementSpec,
  previous: AppliedRenderedAttrs | null,
  nextAttrs: Readonly<Record<string, unknown>> | null
): AppliedRenderedAttrs | null => {
  if (previous) {
    for (const attrName of previous.attrNames) {
      const baseVal = baseSpec.attrs?.[attrName];

      if (baseVal !== undefined) {
        element.setAttribute(attrName, baseVal);
      } else {
        element.removeAttribute(attrName);
      }
    }
    if (previous.hadClassName) {
      if (baseSpec.className) {
        element.className = baseSpec.className;
      } else {
        element.removeAttribute('class');
      }
    }
    for (const styleKey of previous.styleKeys) {
      const baseStyleVal = baseSpec.style?.[styleKey];

      if (baseStyleVal !== undefined) {
        const cssValue =
          typeof baseStyleVal === 'number' &&
          !UNITLESS_STYLE_PROPS.has(styleKey)
            ? `${baseStyleVal}px`
            : String(baseStyleVal);

        if (styleKey.startsWith('--')) {
          element.style.setProperty(styleKey, cssValue);
        } else {
          (element.style as unknown as Record<string, string>)[styleKey] =
            cssValue;
        }
      } else if (styleKey.startsWith('--')) {
        element.style.removeProperty(styleKey);
      } else {
        (element.style as unknown as Record<string, string>)[styleKey] = '';
      }
    }
  }

  if (!nextAttrs) return null;

  const keys = Object.keys(nextAttrs);

  if (keys.length === 0) return null;

  const applied: AppliedRenderedAttrs = {
    attrNames: [],
    hadClassName: false,
    styleKeys: [],
  };

  for (const key of keys) {
    const val = nextAttrs[key];

    if (val === undefined || val === null || val === false) continue;
    if (key === 'className' && typeof val === 'string') {
      if (val.length > 0) {
        element.className = baseSpec.className
          ? `${baseSpec.className} ${val}`
          : val;
        applied.hadClassName = true;
      }
      continue;
    }
    if (key === 'style' && typeof val === 'object' && !Array.isArray(val)) {
      const styleObj = val as Record<string, string | number | undefined>;

      for (const styleKey of Object.keys(styleObj)) {
        const styleVal = styleObj[styleKey];

        if (styleVal === undefined) continue;
        const cssValue =
          typeof styleVal === 'number' && !UNITLESS_STYLE_PROPS.has(styleKey)
            ? `${styleVal}px`
            : String(styleVal);

        if (styleKey.startsWith('--')) {
          element.style.setProperty(styleKey, cssValue);
        } else {
          (element.style as unknown as Record<string, string>)[styleKey] =
            cssValue;
        }
        applied.styleKeys.push(styleKey);
      }
      continue;
    }
    if (
      typeof val === 'string' ||
      typeof val === 'number' ||
      typeof val === 'boolean'
    ) {
      element.setAttribute(key, val === true ? '' : String(val));
      applied.attrNames.push(key);
    }
  }

  return applied.attrNames.length > 0 ||
    applied.hadClassName ||
    applied.styleKeys.length > 0
    ? applied
    : null;
};

export const specsEqual = (
  left: NormalizedDOMElementSpec,
  right: NormalizedDOMElementSpec
): boolean => {
  if (left === right) return true;
  if (left.tag !== right.tag || left.className !== right.className) {
    return false;
  }
  if (
    (left.wrapperTags?.length ?? 0) !== (right.wrapperTags?.length ?? 0) ||
    (left.wrapperTags &&
      right.wrapperTags &&
      left.wrapperTags.some((t, i) => t !== right.wrapperTags?.[i]))
  ) {
    return false;
  }
  const wrapperCount = left.wrapperTags?.length ?? 0;

  for (let w = 0; w < wrapperCount; w += 1) {
    if (left.wrapperClassNames?.[w] !== right.wrapperClassNames?.[w]) {
      return false;
    }
    const lwAttrs = left.wrapperAttrs?.[w];
    const rwAttrs = right.wrapperAttrs?.[w];
    const lwAttrKeys = lwAttrs ? Object.keys(lwAttrs) : null;
    const rwAttrKeys = rwAttrs ? Object.keys(rwAttrs) : null;

    if ((lwAttrKeys?.length ?? 0) !== (rwAttrKeys?.length ?? 0)) return false;
    if (lwAttrKeys && lwAttrs && rwAttrs) {
      for (const k of lwAttrKeys) {
        if (lwAttrs[k] !== rwAttrs[k]) return false;
      }
    }
    const lwStyle = left.wrapperStyles?.[w];
    const rwStyle = right.wrapperStyles?.[w];
    const lwStyleKeys = lwStyle ? Object.keys(lwStyle) : null;
    const rwStyleKeys = rwStyle ? Object.keys(rwStyle) : null;

    if ((lwStyleKeys?.length ?? 0) !== (rwStyleKeys?.length ?? 0)) return false;
    if (lwStyleKeys && lwStyle && rwStyle) {
      for (const k of lwStyleKeys) {
        if (lwStyle[k] !== rwStyle[k]) return false;
      }
    }
  }
  const leftAttrKeys = left.attrs ? Object.keys(left.attrs) : null;
  const rightAttrKeys = right.attrs ? Object.keys(right.attrs) : null;

  if ((leftAttrKeys?.length ?? 0) !== (rightAttrKeys?.length ?? 0)) {
    return false;
  }
  if (leftAttrKeys && left.attrs && right.attrs) {
    for (const k of leftAttrKeys) {
      if (left.attrs[k] !== right.attrs[k]) return false;
    }
  }
  const leftStyleKeys = left.style ? Object.keys(left.style) : null;
  const rightStyleKeys = right.style ? Object.keys(right.style) : null;

  if ((leftStyleKeys?.length ?? 0) !== (rightStyleKeys?.length ?? 0)) {
    return false;
  }
  if (leftStyleKeys && left.style && right.style) {
    for (const k of leftStyleKeys) {
      if (left.style[k] !== right.style[k]) return false;
    }
  }

  return true;
};

export type NativeTextFlowRecord = {
  dom: HTMLSpanElement;
  entries: EditableTextFlowEntry[];
  host: EditableTextFlowHostState;
  parentElement: NativeElementRecord;
};

export type NativeTextLeafRecord = {
  dom: HTMLSpanElement;
  fastTextNode: globalThis.Text | null;
  isLast: boolean;
  isSingleChild: boolean;
  kind: 'text-leaf';
  node: TextNode;
  nodeKey: NodeKey;
  ownRenderRevision: number;
  parentElement: NativeElementRecord | null;
  parentIsInline: boolean;
};

export type NativeElementRecord = {
  appliedRenderedAttrs: AppliedRenderedAttrs | null;
  children: NativeChildRecord[];
  contentHost: HTMLElement;
  dir: 'ltr' | 'rtl' | undefined;
  dom: HTMLElement;
  hasNodeDecorations: boolean;
  isInline: boolean;
  isLast: boolean;
  isSingleChild: boolean;
  kind: 'element';
  node: ElementNode;
  nodeKey: NodeKey;
  ownRenderRevision: number;
  parentElement: NativeElementRecord | null;
  portalChildKeys: readonly NodeKey[] | null;
  portalHost: HTMLSpanElement | null;
  spec: NormalizedDOMElementSpec;
  textFlow: NativeTextFlowRecord | null;
  wrapperElements?: HTMLElement[];
};

export type NativeChildRecord =
  | NativeElementRecord
  | NativeReactIslandRecord
  | NativeTextLeafRecord;

export const getTailAnchor = (rootEl: HTMLDivElement): ChildNode | null => {
  let cursor = rootEl.lastChild;
  let anchor: ChildNode | null = null;

  while (cursor) {
    if (
      cursor.nodeType === 1 &&
      (cursor as Element).hasAttribute('data-editor-root-chrome-ignore') &&
      !(cursor as Element).hasAttribute('data-editor-viewport-boundary')
    ) {
      anchor = cursor;
      cursor = cursor.previousSibling;
      continue;
    }

    break;
  }

  return anchor;
};

export const syncElementDirection = (
  editor: ReturnType<typeof useEditorContext>,
  rec: NativeElementRecord,
  element: ElementNode
) => {
  if (rec.isInline) return;
  const dir = getTextBlockDirection(editor, element);

  recordDrawnBlockDirection(editor, rec.nodeKey, dir);
  if (rec.spec.attrs && 'dir' in rec.spec.attrs) return;
  if (rec.dir !== dir) {
    rec.dir = dir;
    if (dir) {
      rec.dom.setAttribute('dir', dir);
    } else {
      rec.dom.removeAttribute('dir');
    }
  }
};

export const populateTextSpan = (
  doc: Document,
  renderers: BlockFlowRenderers,
  span: HTMLSpanElement,
  textNode: TextNode,
  leafSpec: NormalizedDOMLeafSpec,
  decorations: readonly DecorationSlice[],
  isLast: boolean,
  isSingleChild: boolean,
  parentIsInline: boolean,
  isConnected: boolean,
  parentElementNode: ElementNode | null = null
): globalThis.Text | null => {
  if (span.hasChildNodes()) {
    if (isConnected) {
      markDOMSyncMutationTarget(span, 'childList');
    }
    span.textContent = '';
  }

  const { text } = textNode;
  const marks = extractTextMarks(textNode);
  const {
    domSpec,
    renderLeaf: curRenderLeaf,
    renderText: curRenderText,
  } = renderers;
  const domSync = getDOMTextSyncCapability({
    decorations,
    hasText: text.length > 0,
    marks,
    renderLeaf: domSpec?.leaf ? undefined : curRenderLeaf,
    renderText: curRenderText,
  });

  if (isConnected) {
    markDOMSyncMutationTarget(span, 'attributes', 'data-editor-dom-sync');
    markDOMSyncMutationTarget(
      span,
      'attributes',
      'data-editor-dom-sync-reason'
    );
  }
  if (domSync.enabled) {
    span.setAttribute('data-editor-dom-sync', 'true');
    span.removeAttribute('data-editor-dom-sync-reason');
  } else {
    span.removeAttribute('data-editor-dom-sync');
    if (domSync.reason) {
      span.setAttribute('data-editor-dom-sync-reason', domSync.reason);
    }
  }

  if (text.length === 0) {
    const leafSpan = doc.createElement('span');

    leafSpan.setAttribute('data-editor-leaf', 'true');
    if (leafSpec.className) leafSpan.className = leafSpec.className;
    if (leafSpec.style) applyStyleObject(leafSpan, leafSpec.style);
    if (leafSpec.attrs) {
      for (const k of Object.keys(leafSpec.attrs)) {
        leafSpan.setAttribute(k, leafSpec.attrs[k]);
      }
    }

    let host: HTMLElement = leafSpan;

    for (let t = 0; t < leafSpec.tags.length; t += 1) {
      const markEl = doc.createElement(leafSpec.tags[t]);
      const tagCls = leafSpec.tagClassNames?.[t];
      const tagStyle = leafSpec.tagStyles?.[t];
      const tagAttrs = leafSpec.tagAttrs?.[t];

      if (tagCls) markEl.className = tagCls;
      if (tagStyle) applyStyleObject(markEl, tagStyle);
      if (tagAttrs) {
        for (const k of Object.keys(tagAttrs)) {
          markEl.setAttribute(k, tagAttrs[k]);
        }
      }
      host.appendChild(markEl);
      host = markEl;
    }

    const parentIsEmptyText =
      isSingleChild ||
      (parentElementNode !== null && NodeApi.string(parentElementNode) === '');
    const zeroWidth = resolveTextZeroWidthDisplay({
      isLastChild: isLast,
      parentIsBlockElement: !parentIsInline,
      parentIsEmptyText,
      parentIsVoid: false,
      text: '',
    });
    const zw = doc.createElement('span');

    populateEmptyZeroWidthElement(doc, zw, zeroWidth);
    host.appendChild(zw);
    if (isConnected) {
      markDOMSyncMutationTarget(span, 'childList');
    }
    span.appendChild(leafSpan);

    return null;
  }

  const isPlainSingle =
    leafSpec.tags.length === 0 &&
    !leafSpec.className &&
    !leafSpec.style &&
    !leafSpec.attrs &&
    decorations.length === 0 &&
    !isTrailingDisplayNewline(text, true, isLast);

  if (isPlainSingle) {
    const leafSpan = doc.createElement('span');

    leafSpan.setAttribute('data-editor-leaf', 'true');
    leafSpan.setAttribute('data-editor-string', 'true');
    const tn = doc.createTextNode(text);

    leafSpan.appendChild(tn);
    if (isConnected) {
      markDOMSyncMutationTarget(span, 'childList');
    }
    span.appendChild(leafSpan);

    return tn;
  }

  const segments = segmentText(text, decorations);
  const hasMultiSegments = segments.length > 1 || decorations.length > 0;

  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    const segText = seg.text;
    const trailingNewline = isTrailingDisplayNewline(
      segText,
      i === segments.length - 1,
      isLast
    );
    const displayedText = formatDOMStringText(segText, trailingNewline);

    const leafSpan = doc.createElement('span');

    leafSpan.setAttribute('data-editor-leaf', 'true');
    if (hasMultiSegments) {
      leafSpan.setAttribute('data-editor-leaf-start', String(seg.start));
      leafSpan.setAttribute('data-editor-leaf-end', String(seg.end));
    }
    if (leafSpec.className) leafSpan.className = leafSpec.className;
    if (leafSpec.style) applyStyleObject(leafSpan, leafSpec.style);
    if (leafSpec.attrs) {
      for (const k of Object.keys(leafSpec.attrs)) {
        leafSpan.setAttribute(k, leafSpec.attrs[k]);
      }
    }

    let host: HTMLElement = leafSpan;

    for (let t = 0; t < leafSpec.tags.length; t += 1) {
      const markEl = doc.createElement(leafSpec.tags[t]);
      const tagCls = leafSpec.tagClassNames?.[t];
      const tagStyle = leafSpec.tagStyles?.[t];
      const tagAttrs = leafSpec.tagAttrs?.[t];

      if (tagCls) markEl.className = tagCls;
      if (tagStyle) applyStyleObject(markEl, tagStyle);
      if (tagAttrs) {
        for (const k of Object.keys(tagAttrs)) {
          markEl.setAttribute(k, tagAttrs[k]);
        }
      }
      host.appendChild(markEl);
      host = markEl;
    }

    for (const dec of seg.active) {
      const decSpan = doc.createElement('span');

      applyDecorationAttributes(decSpan, dec.attributes);
      host.appendChild(decSpan);
      host = decSpan;
    }

    const stringSpan = doc.createElement('span');

    stringSpan.setAttribute('data-editor-string', 'true');
    if (trailingNewline) {
      stringSpan.setAttribute('data-editor-length', String(segText.length));
    }
    stringSpan.appendChild(doc.createTextNode(displayedText));
    host.appendChild(stringSpan);
    if (isConnected) {
      markDOMSyncMutationTarget(span, 'childList');
    }
    span.appendChild(leafSpan);
  }

  return null;
};

export const disposeTextFlowRecord = (
  textFlowByNodeKey: Map<NodeKey, NativeTextFlowRecord>,
  tf: NativeTextFlowRecord
) => {
  for (const entry of tf.entries) {
    if (textFlowByNodeKey.get(entry.nodeKey) === tf) {
      textFlowByNodeKey.delete(entry.nodeKey);
    }
  }
  tf.host.bindRoot(null);
};

export type SubtreeUnbindContext = Readonly<{
  binder: NativeNodeBinder;
  editableRuntime: EditableDOMRuntime | null;
  elementRecordsByKey: Map<NodeKey, NativeElementRecord>;
  islandRecordsByKey?: Map<NodeKey, NativeReactIslandRecord>;
  textFlowByNodeKey: Map<NodeKey, NativeTextFlowRecord>;
  textLeafRecordsByKey: Map<NodeKey, NativeTextLeafRecord>;
}>;

export const unbindBlockFlowSubtree = (
  ctx: SubtreeUnbindContext,
  rec: NativeChildRecord
) => {
  if (rec.kind === 'react-island') {
    if (ctx.islandRecordsByKey?.get(rec.nodeKey) === rec) {
      ctx.islandRecordsByKey.delete(rec.nodeKey);
    }

    return;
  }
  if (rec.kind === 'element') {
    if (rec.textFlow) {
      disposeTextFlowRecord(ctx.textFlowByNodeKey, rec.textFlow);
      rec.textFlow = null;
    }
    if (rec.portalHost) {
      if (rec.portalHost.parentNode) {
        markDOMSyncMutationTarget(rec.portalHost.parentNode, 'childList');
        rec.portalHost.remove();
      }
      rec.portalHost = null;
      rec.portalChildKeys = null;
    }
    for (const child of rec.children) {
      unbindBlockFlowSubtree(ctx, child);
    }
    if (rec.hasNodeDecorations) {
      clearNodeDecorationsFromElement(rec.dom);
    }
    ctx.binder.unbind(rec.dom, rec.node, rec.nodeKey);
    ctx.editableRuntime?.renderContract.noteBind(rec.nodeKey);
    if (ctx.elementRecordsByKey.get(rec.nodeKey) === rec) {
      ctx.elementRecordsByKey.delete(rec.nodeKey);
    }
  } else {
    ctx.binder.unbind(rec.dom, rec.node, rec.nodeKey);
    ctx.editableRuntime?.renderContract.noteBind(rec.nodeKey);
    if (ctx.textLeafRecordsByKey.get(rec.nodeKey) === rec) {
      ctx.textLeafRecordsByKey.delete(rec.nodeKey);
    }
  }
};

export const sameDrawnChildKeys = (
  rec: NativeElementRecord,
  expectedKeys: readonly NodeKey[]
): boolean => {
  if (rec.portalChildKeys) {
    if (rec.portalChildKeys.length !== expectedKeys.length) return false;
    for (let i = 0; i < expectedKeys.length; i += 1) {
      if (rec.portalChildKeys[i] !== expectedKeys[i]) return false;
    }

    return true;
  }
  if (rec.textFlow) {
    if (rec.textFlow.entries.length !== expectedKeys.length) return false;
    for (let i = 0; i < expectedKeys.length; i += 1) {
      if (rec.textFlow.entries[i].nodeKey !== expectedKeys[i]) {
        return false;
      }
    }

    return true;
  }
  if (rec.children.length !== expectedKeys.length) return false;
  for (let i = 0; i < expectedKeys.length; i += 1) {
    if (rec.children[i].nodeKey !== expectedKeys[i]) return false;
  }

  return true;
};

export const scanUnchangedBlockFlowEdges = ({
  checkHeldDetached,
  ctx,
  explicitKeys,
  forceKeys,
  isRootLevel,
  lease,
  nextChildren,
  nextRecords,
  parentPath,
  prevRecords,
  revisionMap,
  snapshotIndex,
}: Readonly<{
  checkHeldDetached: boolean;
  ctx: Readonly<{
    binder: NativeNodeBinder;
    decorationStore: ReturnType<typeof useDecorationManager>;
    editableRuntime: EditableDOMRuntime | null;
    editor: ReturnType<typeof useEditorContext>;
  }>;
  explicitKeys: readonly NodeKey[] | null;
  forceKeys: ReadonlySet<NodeKey> | null;
  isRootLevel: boolean;
  lease: EditableDOMRuntime['compositionLease'] | undefined;
  nextChildren: readonly Descendant[];
  nextRecords: NativeChildRecord[];
  parentPath: Path;
  prevRecords: readonly NativeChildRecord[];
  revisionMap: ReadonlyMap<NodeKey, number> | undefined;
  snapshotIndex: Readonly<{ keyAt: (p: Path) => NodeKey | null }>;
}>): Readonly<{ prefixLen: number; suffixLen: number }> => {
  const prevCount = prevRecords.length;
  const nextCount = nextChildren.length;
  const minCount = Math.min(prevCount, nextCount);
  const nextIsSingleChild = nextCount === 1;
  const probeDepth = parentPath.length;
  const probePath: number[] = isRootLevel ? [0] : [...parentPath, 0];
  let prefixLen = 0;

  while (prefixLen < minCount) {
    const prevRec = prevRecords[prefixLen];
    const child = nextChildren[prefixLen];

    if (
      prevRec.node !== child ||
      prevRec.isLast !== (prefixLen === nextCount - 1) ||
      prevRec.isSingleChild !== nextIsSingleChild
    ) {
      break;
    }
    let childKey: NodeKey | null;
    if (explicitKeys) {
      childKey = explicitKeys[prefixLen];
    } else {
      probePath[probeDepth] = prefixLen;
      childKey = snapshotIndex.keyAt(probePath);
    }

    if (
      !childKey ||
      prevRec.nodeKey !== childKey ||
      forceKeys?.has(childKey) ||
      (revisionMap ? (revisionMap.get(childKey) ?? 0) : 0) !==
        prevRec.ownRenderRevision ||
      lease?.keepsDrawn(childKey) ||
      (checkHeldDetached && readPathByNodeKey(ctx.editor, childKey) === null)
    ) {
      break;
    }
    nextRecords[prefixLen] = prevRec;
    prefixLen += 1;
  }

  const maxSuffix = Math.min(prevCount - prefixLen, nextCount - prefixLen);
  let suffixLen = 0;

  while (suffixLen < maxSuffix) {
    const prevIdx = prevCount - 1 - suffixLen;
    const nextIdx = nextCount - 1 - suffixLen;
    const prevRec = prevRecords[prevIdx];
    const child = nextChildren[nextIdx];

    if (
      prevRec.node !== child ||
      prevRec.isLast !== (nextIdx === nextCount - 1) ||
      prevRec.isSingleChild !== nextIsSingleChild
    ) {
      break;
    }
    let childKey: NodeKey | null;
    if (explicitKeys) {
      childKey = explicitKeys[nextIdx];
    } else {
      probePath[probeDepth] = nextIdx;
      childKey = snapshotIndex.keyAt(probePath);
    }

    if (
      !childKey ||
      prevRec.nodeKey !== childKey ||
      forceKeys?.has(childKey) ||
      (revisionMap ? (revisionMap.get(childKey) ?? 0) : 0) !==
        prevRec.ownRenderRevision ||
      lease?.keepsDrawn(childKey) ||
      (checkHeldDetached && readPathByNodeKey(ctx.editor, childKey) === null)
    ) {
      break;
    }
    nextRecords[nextIdx] = prevRec;
    suffixLen += 1;
  }

  return { prefixLen, suffixLen };
};

export const alignBlockFlowChildNodes = (
  contentHost: HTMLElement,
  nextRecords: readonly NativeChildRecord[],
  prefixLen: number,
  suffixLen: number,
  tailAnchor: ChildNode | null
): boolean => {
  const nextCount = nextRecords.length;
  const nextMiddleEnd = nextCount - suffixLen;
  const suffixHead = suffixLen > 0 ? nextRecords[nextMiddleEnd].dom : null;
  const useSuffixCursor =
    suffixHead !== null && suffixHead.parentNode === contentHost;
  let cursor: ChildNode | null = useSuffixCursor ? suffixHead : tailAnchor;
  const startIndex = useSuffixCursor ? nextMiddleEnd - 1 : nextCount - 1;
  let moved = false;

  for (let i = startIndex; i >= prefixLen; i -= 1) {
    const rec = nextRecords[i];
    const el = rec.dom;

    if (!el) continue;
    // React owns mounting and unmounting island roots; never re-attach a detached island DOM node.
    if (rec.kind === 'react-island' && el.parentNode !== contentHost) {
      continue;
    }
    if (el.parentNode !== contentHost || el.nextSibling !== cursor) {
      markDOMSyncMutationTarget(contentHost, 'childList');
      if (cursor) cursor.before(el);
      else contentHost.append(el);
      moved = true;
    }
    cursor = el;
  }

  return moved;
};
