import React, { useContext, useInsertionEffect, useState } from 'react';

import { type NodeKey, NodeApi, type Path, type Text as TextNode } from '../..';
import {
  markDOMSyncMutationTarget,
  releaseDOMTextFlowRecordIndex,
  resolveDOMTextFlowRecordDOMText,
  setDOMTextFlowRecordIndex,
  setDOMTextFlowRecordIndexes,
} from '../../dom/internal';
import { readDOMTextFlowPaint } from '../../dom/plugin/dom-text-flow-index';
import {
  type PliteDecorationStore,
  useDecorationManager,
} from '../decoration-context';
import {
  getDecorationSliceIdentity,
  getDecorationPaintChange,
  getNativeMappedDecorationInsertion,
  type DecorationAttributes,
  type DecorationSlice,
} from '../decoration-source';
import type { EditableDOMRuntime } from '../editable/editable-dom-runtime';
import { getPureTextInsertion } from '../editable/native-text-input-delta';
import {
  readNodeByKey,
  readPathByNodeKey,
} from '../editable/runtime-live-state';
import { EditableDOMRuntimeContext } from '../hooks/use-claim-editable-dom-commit';
import { useEditorContext } from '../hooks/use-editor-context';
import {
  type EditorSelectorContextValue,
  useRequiredEditorSelectorContext,
} from '../hooks/use-editor-selector';
import { useIsomorphicLayoutEffect } from '../hooks/use-isomorphic-layout-effect';
import { createPliteNodeFlowRootBinding } from '../hooks/use-plite-node-ref';
import type { EditorContextValue } from '../plugin/with-react';
import { recordPliteReactRender } from '../render-profiler';

export type EditableBlockEnv = Readonly<{
  canRenderImperativeTextFlow: boolean;
  decorationStore: PliteDecorationStore | null;
  editableRuntime: EditableDOMRuntime | null;
  editor: EditorContextValue;
  hasStructuralDecorations: boolean;
  hydrated: boolean;
  selectorContext: EditorSelectorContextValue;
}>;

export const EditableBlockEnvContext =
  React.createContext<EditableBlockEnv | null>(null);

export type EditableTextFlowEntry = Readonly<{
  isLast: boolean;
  node: TextNode;
  nodeKey: NodeKey;
  path: Path;
}>;

type TextFlowSegment = Readonly<{
  decorations: readonly DecorationSlice[];
  end: number;
  identity: string;
  start: number;
  text: string;
}>;

type TextFlowSegmentPlan = Readonly<{
  boundaryVisits: number;
  segments: readonly TextFlowSegment[];
}>;

const EMPTY_TEXT_FLOW_SEGMENT: TextFlowSegment = {
  decorations: [],
  end: 0,
  identity: 'zero-width',
  start: 0,
  text: '',
};

type TextFlowPaint = ReturnType<typeof readDOMTextFlowPaint>;

type DecorationDOMRecord = {
  attributeNames: Set<string>;
  element: HTMLSpanElement;
  identity: string;
};

const shouldDeferTextFlowReconcileForNativeInput = ({
  activeIntent,
  pendingNativeTextInputRepairPathKey,
  receivedUserInput,
}: {
  activeIntent: string | null;
  pendingNativeTextInputRepairPathKey: string | null | undefined;
  receivedUserInput: boolean;
}) =>
  receivedUserInput &&
  activeIntent === 'text-insert' &&
  pendingNativeTextInputRepairPathKey != null;

type SegmentDOMRecord = {
  bindingIndex: number;
  bindingHost: HTMLElement | null;
  bindingRecord: TextDOMRecord | null;
  decorationRecords: DecorationDOMRecord[];
  decorations: readonly DecorationSlice[];
  domLength: number;
  end: number;
  identity: string;
  leaf: HTMLSpanElement | null;
  rootNode: globalThis.ChildNode;
  start: number;
  stringElement: HTMLSpanElement | null;
  text: string;
  textNode: globalThis.Text;
};

type TextDOMRecord = {
  bindingDirtyFrom?: number;
  bound: boolean;
  decorationIndexByIdentity: Map<string, number> | null;
  decorations: readonly DecorationSlice[];
  isLast: boolean;
  node: TextNode;
  nodeKey: NodeKey;
  path: Path | null;
  paintChange?: {
    before: ChildNode[];
    after: ChildNode[];
    anchor: ChildNode | null;
    from: number;
    to: number;
  };
  segments: SegmentDOMRecord[];
  shiftAfterSegment: number;
  shiftDelta: number;
  text: string;
};

type TextFlowDOMState = {
  binding: ReturnType<typeof createPliteNodeFlowRootBinding> | null;
  deferredTextChangeCount: number;
  incrementalTextChangeCount: number;
  reconcileCount: number;
  reconcileMs: number;
  rebuildCount: number;
  records: TextDOMRecord[];
  rootNodes: globalThis.Node[];
};
const UNITLESS_STYLE_PROPERTIES = new Set([
  'animationIterationCount',
  'borderImageOutset',
  'borderImageSlice',
  'borderImageWidth',
  'boxFlex',
  'boxFlexGroup',
  'boxOrdinalGroup',
  'columnCount',
  'columns',
  'flex',
  'flexGrow',
  'flexNegative',
  'flexOrder',
  'flexPositive',
  'flexShrink',
  'fontWeight',
  'gridArea',
  'gridColumn',
  'gridColumnEnd',
  'gridColumnSpan',
  'gridColumnStart',
  'gridRow',
  'gridRowEnd',
  'gridRowSpan',
  'gridRowStart',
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

const samePath = (left: Path, right: Path) =>
  left.length === right.length &&
  left.every((part, index) => part === right[index]);

const clampOffset = (text: string, offset: number) =>
  Math.max(0, Math.min(text.length, offset));

const compileOrderedNonOverlappingSegments = (
  text: string,
  decorations: readonly DecorationSlice[],
  windowStart: number,
  windowEnd: number
): TextFlowSegmentPlan | null => {
  const ranges: Array<{
    decoration: DecorationSlice;
    end: number;
    start: number;
  }> = [];
  let previousEnd = 0;

  for (const decoration of decorations) {
    const start = clampOffset(text, decoration.start);
    const end = clampOffset(text, decoration.end);

    if (end <= start) continue;
    if (start < previousEnd) return null;
    ranges.push({ decoration, end, start });
    previousEnd = end;
  }

  const segments: TextFlowSegment[] = [];
  let cursor = 0;
  let previousBoundary = 'start';
  let boundaryVisits = 0;

  for (const { decoration, end, start } of ranges) {
    if (start > cursor && cursor < windowEnd && start > windowStart) {
      segments.push({
        decorations: [],
        end: Math.min(start, windowEnd),
        identity: `gap:${previousBoundary}:start:${getDecorationSliceIdentity(
          decoration
        )}:0`,
        start: Math.max(cursor, windowStart),
        text: text.slice(
          Math.max(cursor, windowStart),
          Math.min(start, windowEnd)
        ),
      });
    }
    if (start < windowEnd && end > windowStart) {
      boundaryVisits += 2;
      segments.push({
        decorations: [decoration],
        end: Math.min(end, windowEnd),
        identity: `active:${getDecorationSliceIdentity(decoration)}:0`,
        start: Math.max(start, windowStart),
        text: text.slice(
          Math.max(start, windowStart),
          Math.min(end, windowEnd)
        ),
      });
    }
    cursor = end;
    previousBoundary = `end:${getDecorationSliceIdentity(decoration)}`;
  }
  if (cursor < windowEnd) {
    segments.push({
      decorations: [],
      end: windowEnd,
      identity: `gap:${previousBoundary}:end:0`,
      start: Math.max(cursor, windowStart),
      text: text.slice(Math.max(cursor, windowStart), windowEnd),
    });
  }

  return { boundaryVisits, segments };
};

const compileTextFlowWindow = (
  text: string,
  decorations: readonly DecorationSlice[],
  windowStart: number,
  windowEnd: number
): TextFlowSegmentPlan => {
  if (windowEnd <= windowStart) return { boundaryVisits: 0, segments: [] };
  if (decorations.length === 0) {
    return {
      boundaryVisits: 0,
      segments: [
        {
          decorations: [],
          end: windowEnd,
          identity: 'plain',
          start: windowStart,
          text: text.slice(windowStart, windowEnd),
        },
      ],
    };
  }
  const ordered = compileOrderedNonOverlappingSegments(
    text,
    decorations,
    windowStart,
    windowEnd
  );

  if (ordered) return ordered;

  const eventDecorationCount = decorations.length;
  const eventStride = eventDecorationCount * 2 + 1;
  const events: number[] = [];

  for (let index = 0; index < decorations.length; index++) {
    const decoration = decorations[index];
    const start = clampOffset(text, decoration.start);
    const end = clampOffset(text, decoration.end);

    if (end <= start) continue;
    events.push(start * eventStride + eventDecorationCount + index);
    events.push(end * eventStride + index);
  }
  events.sort((left, right) => left - right);
  const getEventOffset = (event: number) => Math.floor(event / eventStride);
  const readEvent = (event: number) => {
    const remainder = event % eventStride;
    const isStart = remainder >= eventDecorationCount;

    return {
      decorationIndex: isStart ? remainder - eventDecorationCount : remainder,
      isStart,
    };
  };

  const active = new Set<number>();
  const identityCounts = new Map<string, number>();
  const segments: TextFlowSegment[] = [];
  let cursor = 0;
  let eventIndex = 0;
  let previousBoundary = 'start';

  while (
    eventIndex < events.length &&
    getEventOffset(events[eventIndex]) === 0
  ) {
    const event = readEvent(events[eventIndex]);

    if (event.isStart) active.add(event.decorationIndex);
    else active.delete(event.decorationIndex);
    eventIndex += 1;
  }

  while (cursor < windowEnd) {
    const nextOffset = Math.min(
      text.length,
      events[eventIndex] === undefined
        ? text.length
        : getEventOffset(events[eventIndex])
    );
    const boundaryEventStart = eventIndex;
    let nextEventIndex = eventIndex;

    while (
      nextEventIndex < events.length &&
      getEventOffset(events[nextEventIndex]) === nextOffset
    ) {
      nextEventIndex += 1;
    }

    if (nextOffset > cursor) {
      const activeIndexes = [...active].sort((left, right) => left - right);
      const activeDecorations = activeIndexes.map(
        (index) => decorations[index]
      );
      let nextBoundary = '';

      for (
        let boundaryIndex = boundaryEventStart;
        boundaryIndex < nextEventIndex;
        boundaryIndex++
      ) {
        const event = readEvent(events[boundaryIndex]);

        nextBoundary += `${nextBoundary ? ',' : ''}${
          event.isStart ? 'start' : 'end'
        }:${getDecorationSliceIdentity(decorations[event.decorationIndex])}`;
      }
      if (!nextBoundary) nextBoundary = 'end';
      const identityBase =
        activeDecorations.length > 0
          ? `active:${activeDecorations
              .map(getDecorationSliceIdentity)
              .join(',')}`
          : `gap:${previousBoundary}:${nextBoundary}`;
      const identityCount = identityCounts.get(identityBase) ?? 0;

      identityCounts.set(identityBase, identityCount + 1);
      if (nextOffset > windowStart) {
        segments.push({
          decorations: activeDecorations,
          end: Math.min(nextOffset, windowEnd),
          identity: `${identityBase}:${identityCount}`,
          start: Math.max(cursor, windowStart),
          text: text.slice(
            Math.max(cursor, windowStart),
            Math.min(nextOffset, windowEnd)
          ),
        });
      }
      previousBoundary = nextBoundary;
    }

    for (
      let boundaryIndex = boundaryEventStart;
      boundaryIndex < nextEventIndex;
      boundaryIndex++
    ) {
      const event = readEvent(events[boundaryIndex]);

      if (event.isStart) active.add(event.decorationIndex);
      else active.delete(event.decorationIndex);
    }
    cursor = nextOffset;
    eventIndex = nextEventIndex;
  }

  return { boundaryVisits: events.length, segments };
};

export const compileTextFlowSegments = (
  text: string,
  decorations: readonly DecorationSlice[]
) => compileTextFlowWindow(text, decorations, 0, text.length);

const compileImperativeTextFlowSegments = (
  text: string,
  decorations: readonly DecorationSlice[]
): TextFlowSegmentPlan =>
  text.length === 0
    ? { boundaryVisits: 0, segments: [EMPTY_TEXT_FLOW_SEGMENT] }
    : compileTextFlowSegments(text, decorations);

const toCSSPropertyName = (name: string) =>
  name.startsWith('--')
    ? name
    : name.replace(/[A-Z]/g, (character) => `-${character.toLowerCase()}`);

const setExpectedAttribute = (
  element: HTMLElement,
  name: string,
  value: string
) => {
  if (element.getAttribute(name) === value) return;
  markDOMSyncMutationTarget(element, 'attributes', name);
  element.setAttribute(name, value);
};

const removeExpectedAttribute = (element: HTMLElement, name: string) => {
  if (!element.hasAttribute(name)) return;
  markDOMSyncMutationTarget(element, 'attributes', name);
  element.removeAttribute(name);
};

const syncRecordAttributes = (
  root: HTMLElement,
  records: readonly TextDOMRecord[]
) => {
  const single = records.length === 1 ? records[0] : null;

  if (single) {
    setExpectedAttribute(root, 'data-editor-node-key', single.nodeKey);
  } else {
    removeExpectedAttribute(root, 'data-editor-node-key');
  }
  if (single?.path) {
    setExpectedAttribute(root, 'data-editor-path', single.path.join(','));
  } else {
    removeExpectedAttribute(root, 'data-editor-path');
  }
};

const toDOMAttributeValue = (value: unknown) => {
  if (typeof value === 'string') return value;
  if (typeof value === 'boolean' || typeof value === 'number') {
    return String(value);
  }

  return null;
};

const toDOMStyleValue = (property: string, value: unknown) => {
  if (typeof value === 'number') {
    return value !== 0 && !UNITLESS_STYLE_PROPERTIES.has(property)
      ? `${value}px`
      : String(value);
  }
  if (typeof value === 'string') return value;

  return null;
};

const applyDecorationAttributes = (
  element: HTMLElement,
  attributes: DecorationAttributes,
  previousNames: Set<string>,
  trackMutation = true
) => {
  const nextNames = new Set(Object.keys(attributes));

  for (const name of previousNames) {
    if (nextNames.has(name)) continue;
    const attributeName = name === 'className' ? 'class' : name;

    if (trackMutation) removeExpectedAttribute(element, attributeName);
    else element.removeAttribute(attributeName);
  }

  for (const [name, value] of Object.entries(attributes)) {
    if (name === 'className') {
      const attributeValue = toDOMAttributeValue(value);

      if (attributeValue === null) {
        if (trackMutation) removeExpectedAttribute(element, 'class');
        else element.removeAttribute('class');
      } else if (trackMutation) {
        setExpectedAttribute(element, 'class', attributeValue);
      } else {
        element.setAttribute('class', attributeValue);
      }
      continue;
    }
    if (name === 'style') {
      if (trackMutation) {
        markDOMSyncMutationTarget(element, 'attributes', 'style');
      }
      element.removeAttribute('style');
      for (const [property, styleValue] of Object.entries(
        (value ?? {}) as Record<string, unknown>
      )) {
        const cssValue = toDOMStyleValue(property, styleValue);

        if (cssValue === null) continue;
        element.style.setProperty(toCSSPropertyName(property), cssValue);
      }
      continue;
    }
    const attributeValue = toDOMAttributeValue(value);

    if (attributeValue === null) {
      if (trackMutation) removeExpectedAttribute(element, name);
      else element.removeAttribute(name);
    } else if (trackMutation) {
      setExpectedAttribute(element, name, attributeValue);
    } else {
      element.setAttribute(name, attributeValue);
    }
  }

  return nextNames;
};

const getDisplayedText = (
  segment: TextFlowSegment,
  index: number,
  count: number,
  isLast: boolean
) =>
  segment === EMPTY_TEXT_FLOW_SEGMENT
    ? '\uFEFF'
    : isLast && index === count - 1 && segment.text.endsWith('\n')
      ? `${segment.text}\n`
      : segment.text;

const updateStringMetadata = (
  stringElement: HTMLSpanElement,
  segment: TextFlowSegment,
  index: number,
  count: number,
  isLast: boolean,
  trackMutation = true
) => {
  if (trackMutation) {
    setExpectedAttribute(stringElement, 'data-editor-string', 'true');
  } else {
    stringElement.setAttribute('data-editor-string', 'true');
  }
  if (isLast && index === count - 1 && segment.text.endsWith('\n')) {
    if (trackMutation) {
      setExpectedAttribute(
        stringElement,
        'data-editor-length',
        String(segment.text.length)
      );
    } else {
      stringElement.setAttribute(
        'data-editor-length',
        String(segment.text.length)
      );
    }
  } else if (trackMutation) {
    removeExpectedAttribute(stringElement, 'data-editor-length');
  }
};

const requiresSegmentWrapper = (
  segment: TextFlowSegment,
  index: number,
  count: number,
  isLast: boolean
) =>
  segment === EMPTY_TEXT_FLOW_SEGMENT ||
  segment.decorations.length > 0 ||
  (isLast && index === count - 1 && segment.text.endsWith('\n'));

const createSegmentRecord = (
  document: Document,
  segment: TextFlowSegment,
  index: number,
  count: number,
  isLast: boolean
): SegmentDOMRecord => {
  const displayedText = getDisplayedText(segment, index, count, isLast);

  if (segment === EMPTY_TEXT_FLOW_SEGMENT) {
    const zeroWidth = document.createElement('span');
    const textNode = document.createTextNode(displayedText);

    zeroWidth.setAttribute('data-editor-zero-width', 'z');
    zeroWidth.setAttribute('data-editor-length', '0');
    zeroWidth.append(textNode);

    return {
      bindingIndex: -1,
      bindingHost: null,
      bindingRecord: null,
      decorationRecords: [],
      decorations: [],
      domLength: displayedText.length,
      end: 0,
      identity: segment.identity,
      leaf: zeroWidth,
      rootNode: zeroWidth,
      start: 0,
      stringElement: zeroWidth,
      text: '',
      textNode,
    };
  }

  if (!requiresSegmentWrapper(segment, index, count, isLast)) {
    const textNode = document.createTextNode(displayedText);

    return {
      bindingIndex: -1,
      bindingHost: null,
      bindingRecord: null,
      decorationRecords: [],
      decorations: [],
      domLength: displayedText.length,
      end: segment.end,
      identity: segment.identity,
      leaf: null,
      rootNode: textNode,
      start: segment.start,
      stringElement: null,
      text: segment.text,
      textNode,
    };
  }

  const decorationRecords = segment.decorations.map((decoration) => {
    const element = document.createElement('span');

    return {
      attributeNames: applyDecorationAttributes(
        element,
        decoration.attributes,
        new Set(),
        false
      ),
      element,
      identity: getDecorationSliceIdentity(decoration),
    };
  });
  const leaf = decorationRecords[0]?.element ?? document.createElement('span');
  const stringElement = decorationRecords.at(-1)?.element ?? leaf;

  for (let layer = 1; layer < decorationRecords.length; layer++) {
    decorationRecords[layer - 1].element.append(
      decorationRecords[layer].element
    );
  }
  updateStringMetadata(stringElement, segment, index, count, isLast, false);
  const textNode = document.createTextNode(displayedText);

  stringElement.append(textNode);

  return {
    bindingIndex: -1,
    bindingHost: null,
    bindingRecord: null,
    decorationRecords,
    decorations: segment.decorations,
    domLength: displayedText.length,
    end: segment.end,
    identity: segment.identity,
    leaf,
    rootNode: leaf,
    start: segment.start,
    stringElement,
    text: segment.text,
    textNode,
  };
};

const createPlainSegmentRecord = (
  document: Document,
  text: string
): SegmentDOMRecord => {
  const textNode = document.createTextNode(text);

  return {
    bindingIndex: -1,
    bindingHost: null,
    bindingRecord: null,
    decorationRecords: [],
    decorations: [],
    domLength: text.length,
    end: text.length,
    identity: 'plain',
    leaf: null,
    rootNode: textNode,
    start: 0,
    stringElement: null,
    text,
    textNode,
  };
};

const canReuseSegmentRecord = (
  record: SegmentDOMRecord,
  segment: TextFlowSegment,
  index: number,
  count: number,
  isLast: boolean,
  paint: TextFlowPaint
) => {
  if (segment === EMPTY_TEXT_FLOW_SEGMENT) {
    return (
      record.identity === EMPTY_TEXT_FLOW_SEGMENT.identity &&
      record.stringElement === record.rootNode &&
      record.stringElement?.getAttribute('data-editor-zero-width') === 'z' &&
      record.stringElement.getAttribute('data-editor-length') === '0' &&
      record.textNode.nodeValue === '\uFEFF' &&
      paint.isClean(record)
    );
  }

  return (
    (paint.isClean(record) ||
      (record.rootNode.isConnected &&
        (!record.leaf ||
          !record.stringElement ||
          record.stringElement === record.leaf ||
          record.leaf.contains(record.stringElement)) &&
        record.decorationRecords.every(
          ({ element }, decorationIndex) =>
            decorationIndex === record.decorationRecords.length - 1 ||
            (element.childNodes.length === 1 &&
              element.firstChild ===
                record.decorationRecords[decorationIndex + 1].element)
        ))) &&
    (record.leaf !== null) ===
      requiresSegmentWrapper(segment, index, count, isLast) &&
    record.decorationRecords.length === segment.decorations.length &&
    record.decorationRecords.every(
      ({ identity }, decorationIndex) =>
        identity ===
        getDecorationSliceIdentity(segment.decorations[decorationIndex])
    ) &&
    record.decorations.length === segment.decorations.length &&
    record.decorations.every(
      (decoration, decorationIndex) =>
        getDecorationSliceIdentity(decoration) ===
        getDecorationSliceIdentity(segment.decorations[decorationIndex])
    )
  );
};

const updateSegmentRecord = (
  record: SegmentDOMRecord,
  segment: TextFlowSegment,
  index: number,
  count: number,
  isLast: boolean,
  paint: TextFlowPaint
) => {
  const displayedText = getDisplayedText(segment, index, count, isLast);
  let changedTextDOM = false;

  if (
    paint.isClean(record) &&
    record.text === segment.text &&
    record.domLength === displayedText.length &&
    record.decorations.length === segment.decorations.length &&
    record.decorations.every((previous, decorationIndex) =>
      sameDecorationAttributes(
        previous.attributes,
        segment.decorations[decorationIndex].attributes
      )
    )
  ) {
    record.end = segment.end;
    record.start = segment.start;
    record.decorations = segment.decorations;
    return false;
  }
  if (!record.leaf || !record.stringElement) {
    if (record.textNode.nodeValue !== displayedText) {
      markDOMSyncMutationTarget(record.textNode, 'characterData');
      record.textNode.nodeValue = displayedText;
      changedTextDOM = true;
    }
    record.end = segment.end;
    record.domLength = displayedText.length;
    record.start = segment.start;
    record.text = segment.text;
    return changedTextDOM;
  }

  for (
    let decorationIndex = 0;
    decorationIndex < segment.decorations.length;
    decorationIndex++
  ) {
    const decoration = segment.decorations[decorationIndex];
    const decorationRecord = record.decorationRecords[decorationIndex];

    decorationRecord.attributeNames = applyDecorationAttributes(
      decorationRecord.element,
      decoration.attributes,
      decorationRecord.attributeNames
    );
  }
  updateStringMetadata(record.stringElement, segment, index, count, isLast);
  const stringChildren = Array.from(record.stringElement.childNodes);
  const browserTextNodes = stringChildren.filter(
    (node): node is globalThis.Text => node.nodeType === Node.TEXT_NODE
  );
  const canAdoptBrowserText =
    browserTextNodes.length > 0 &&
    browserTextNodes.length === stringChildren.length &&
    record.stringElement.textContent === displayedText;

  if (canAdoptBrowserText) {
    changedTextDOM = record.textNode !== browserTextNodes[0];
    record.textNode = browserTextNodes[0];
  } else if (
    record.stringElement.childNodes.length !== 1 ||
    record.stringElement.firstChild !== record.textNode
  ) {
    markDOMSyncMutationTarget(record.stringElement, 'childList');
    record.stringElement.replaceChildren(record.textNode);
    changedTextDOM = true;
  }

  if (!canAdoptBrowserText && record.textNode.nodeValue !== displayedText) {
    markDOMSyncMutationTarget(record.textNode, 'characterData');
    record.textNode.nodeValue = displayedText;
    changedTextDOM = true;
  }
  record.end = segment.end;
  record.decorations = segment.decorations;
  record.domLength = displayedText.length;
  record.start = segment.start;
  record.text = segment.text;
  return changedTextDOM;
};

const sameDecorationAttributes = (
  left: DecorationAttributes,
  right: DecorationAttributes
) => {
  if (left === right) return true;
  const leftNames = Object.keys(left);
  const rightNames = Object.keys(right);

  return (
    leftNames.length === rightNames.length &&
    leftNames.every((name) =>
      Object.is(
        (left as Record<string, unknown>)[name],
        (right as Record<string, unknown>)[name]
      )
    )
  );
};

const reconcileDecorationAttributeChange = (
  record: TextDOMRecord,
  nextDecorations: readonly DecorationSlice[]
) => {
  if (record.decorations.length !== nextDecorations.length) return false;
  const changedIdentities = new Set<string>();

  for (let index = 0; index < record.decorations.length; index++) {
    const previous = record.decorations[index];
    const next = nextDecorations[index];

    if (
      getDecorationSliceIdentity(previous) !==
        getDecorationSliceIdentity(next) ||
      previous.start !== next.start ||
      previous.end !== next.end
    ) {
      return false;
    }
    if (!sameDecorationAttributes(previous.attributes, next.attributes)) {
      changedIdentities.add(getDecorationSliceIdentity(next));
    }
  }

  if (changedIdentities.size === 0) return true;
  const decorationsByIdentity = new Map(
    nextDecorations.map((decoration) => [
      getDecorationSliceIdentity(decoration),
      decoration,
    ])
  );

  for (const segment of record.segments) {
    if (
      !segment.decorations.some((decoration) =>
        changedIdentities.has(getDecorationSliceIdentity(decoration))
      )
    ) {
      continue;
    }
    const segmentDecorations = segment.decorations.flatMap((current) => {
      const decoration = decorationsByIdentity.get(
        getDecorationSliceIdentity(current)
      );

      return decoration ? [decoration] : [];
    });

    if (segment.decorationRecords.length !== segmentDecorations.length) {
      return false;
    }
    for (let index = 0; index < segmentDecorations.length; index++) {
      const decoration = segmentDecorations[index];
      const decorationRecord = segment.decorationRecords[index];

      if (
        decorationRecord.identity !== getDecorationSliceIdentity(decoration)
      ) {
        return false;
      }
      decorationRecord.attributeNames = applyDecorationAttributes(
        decorationRecord.element,
        decoration.attributes,
        decorationRecord.attributeNames
      );
    }
    segment.decorations = segmentDecorations;
  }

  return true;
};

const followsInsertion = (
  previous: DecorationSlice,
  next: DecorationSlice,
  insertion: { length: number; start: number }
) => {
  const expectedStart =
    previous.start >= insertion.start
      ? previous.start + insertion.length
      : previous.start;
  const expectedEnd =
    previous.end > insertion.start
      ? previous.end + insertion.length
      : previous.end;

  return next.start === expectedStart && next.end === expectedEnd;
};

const reconcilePureInsertion = ({
  requireDOMMatch,
  isLast,
  nextDecorations,
  nextText,
  paint,
  record,
}: {
  requireDOMMatch: boolean;
  isLast: boolean;
  nextDecorations: readonly DecorationSlice[];
  nextText: string;
  paint: TextFlowPaint;
  record: TextDOMRecord;
}) => {
  const textInsertion = getPureTextInsertion(record.text, nextText);
  const insertion = textInsertion
    ? { length: textInsertion.text.length, start: textInsertion.offset }
    : null;

  if (
    !insertion ||
    record.isLast !== isLast ||
    record.decorations.length !== nextDecorations.length
  ) {
    return 'failed' as const;
  }
  const getSegmentShift = (index: number) =>
    index > record.shiftAfterSegment ? record.shiftDelta : 0;
  let low = 0;
  let high = record.segments.length - 1;

  while (low < high) {
    const middle = Math.floor((low + high) / 2);

    if (
      record.segments[middle].end + getSegmentShift(middle) <=
      insertion.start
    ) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  const targetIndex = low;
  const targetShift = getSegmentShift(targetIndex);
  const targetStart = record.segments[targetIndex]?.start + targetShift;
  const targetEnd = record.segments[targetIndex]?.end + targetShift;

  if (
    targetStart === undefined ||
    targetEnd === undefined ||
    targetStart >= insertion.start ||
    insertion.start > targetEnd ||
    (insertion.start === targetEnd &&
      (targetIndex !== record.segments.length - 1 ||
        record.segments[targetIndex].decorations.length > 0)) ||
    (record.shiftDelta !== 0 && targetIndex !== record.shiftAfterSegment)
  ) {
    return 'failed' as const;
  }
  const target = record.segments[targetIndex];
  const dirtyRange = paint.getDirtyRange(record);
  const validateRetainedSegments =
    dirtyRange === null ||
    (dirtyRange !== undefined &&
      (dirtyRange.start < targetStart || dirtyRange.end > targetEnd));

  if (validateRetainedSegments) {
    for (let index = 0; index < record.segments.length; index++) {
      const segment = record.segments[index];

      if (
        index !== targetIndex &&
        !canReuseSegmentRecord(
          segment,
          segment,
          index,
          record.segments.length,
          isLast,
          paint
        )
      ) {
        return 'failed' as const;
      }
    }
  }
  const localOffset = insertion.start - targetStart;
  const insertedText = nextText.slice(
    insertion.start,
    insertion.start + insertion.length
  );
  const targetText =
    target.text.slice(0, localOffset) +
    insertedText +
    target.text.slice(localOffset);
  const displayedTargetText =
    isLast &&
    targetIndex === record.segments.length - 1 &&
    targetText.endsWith('\n')
      ? `${targetText}\n`
      : targetText;
  if (!target.leaf && displayedTargetText !== targetText) {
    return 'failed' as const;
  }
  const domMatchesInsertion =
    target.rootNode.textContent === displayedTargetText;

  if (requireDOMMatch && !domMatchesInsertion) return 'failed' as const;
  let decorationsAreUnchanged = record.decorations === nextDecorations;
  let decorationsFollowInsertion = decorationsAreUnchanged;
  let hasAffectedDecoration = false;
  const mappedInsertion = getNativeMappedDecorationInsertion(
    record.decorations,
    nextDecorations
  );
  const followsKnownNativeMapping =
    mappedInsertion?.offset === insertion.start &&
    mappedInsertion.length === insertion.length;

  if (followsKnownNativeMapping) {
    hasAffectedDecoration = true;
    decorationsFollowInsertion = true;
  } else {
    decorationsAreUnchanged = true;
    decorationsFollowInsertion = true;

    for (let index = 0; index < record.decorations.length; index++) {
      const previous = record.decorations[index];
      const next = nextDecorations[index];

      if (
        getDecorationSliceIdentity(previous) !==
          getDecorationSliceIdentity(next) ||
        (previous.attributes !== next.attributes &&
          !sameDecorationAttributes(previous.attributes, next.attributes))
      ) {
        return 'failed' as const;
      }
      if (previous.start !== next.start || previous.end !== next.end) {
        decorationsAreUnchanged = false;
      }
      if (previous.start >= insertion.start || previous.end > insertion.start) {
        hasAffectedDecoration = true;
      }
      if (!followsInsertion(previous, next, insertion)) {
        decorationsFollowInsertion = false;
      }
    }
  }

  if (!decorationsFollowInsertion) {
    return decorationsAreUnchanged &&
      hasAffectedDecoration &&
      domMatchesInsertion
      ? ('deferred' as const)
      : ('failed' as const);
  }

  const targetDecorations = (() => {
    if (target.decorations.length === 0) return [];

    const decorationIndexByIdentity =
      record.decorationIndexByIdentity ??
      new Map(
        record.decorations.map(
          (decoration, index) =>
            [getDecorationSliceIdentity(decoration), index] as const
        )
      );

    record.decorationIndexByIdentity = decorationIndexByIdentity;

    return target.decorations.flatMap((targetDecoration) => {
      const index = decorationIndexByIdentity.get(
        getDecorationSliceIdentity(targetDecoration)
      );
      const decoration =
        index === undefined ? undefined : nextDecorations[index];

      return decoration ? [decoration] : [];
    });
  })();

  if (targetDecorations.length !== target.decorations.length) {
    return 'failed' as const;
  }
  if (validateRetainedSegments) {
    for (let index = 0; index < record.segments.length; index++) {
      if (index === targetIndex) continue;
      const segment = record.segments[index];

      updateSegmentRecord(
        segment,
        segment,
        index,
        record.segments.length,
        isLast,
        paint
      );
    }
  }
  record.shiftAfterSegment = targetIndex;
  record.shiftDelta += insertion.length;
  target.end = targetEnd + insertion.length;
  target.start = targetStart;
  updateSegmentRecord(
    target,
    {
      decorations: targetDecorations,
      end: target.end,
      identity: target.identity,
      start: target.start,
      text: nextText.slice(targetStart, targetEnd + insertion.length),
    },
    targetIndex,
    record.segments.length,
    isLast,
    paint
  );
  if (validateRetainedSegments) paint.markClean(record);
  else paint.markClean(record, targetIndex, targetIndex + 1);

  return 'reconciled' as const;
};

const reconcilePaintChange = (
  document: Document,
  record: TextDOMRecord,
  text: string,
  decorations: readonly DecorationSlice[],
  isLast: boolean,
  paint: TextFlowPaint
) => {
  if (record.segments.length === 0 || record.isLast !== isLast) return null;
  const dirty = paint.getDirtyRange(record);
  const change = getDecorationPaintChange(record.decorations, decorations);

  if (dirty === null || !change) return null;
  const insertion =
    record.text === text ? null : getPureTextInsertion(record.text, text);

  if (record.text !== text && !insertion) return null;
  const delta = text.length - record.text.length;
  const start = Math.min(
    change.start,
    dirty?.start ?? Infinity,
    insertion?.offset ?? Infinity
  );
  const end = Math.max(
    change.end,
    dirty ? dirty.end + delta : 0,
    insertion ? insertion.offset + insertion.text.length : 0
  );
  const bounds = (index: number) => {
    const segment = record.segments[index];
    const shift = index > record.shiftAfterSegment ? record.shiftDelta : 0;

    return { start: segment.start + shift, end: segment.end + shift };
  };
  let from = 0;

  while (from < record.segments.length && bounds(from).end < start) from += 1;
  from = Math.max(0, Math.min(from, record.segments.length - 1));
  let to = from;

  while (to < record.segments.length && bounds(to).start <= end) to += 1;
  to = Math.max(from + 1, to);
  const windowStart = bounds(from).start;
  const windowEnd = Math.min(text.length, bounds(to - 1).end + delta);
  const plan = compileTextFlowWindow(text, decorations, windowStart, windowEnd);
  const oldMiddle = record.segments.slice(from, to);
  const result = reconcileSegments(
    document,
    oldMiddle,
    plan,
    isLast && to === record.segments.length,
    paint
  );

  record.paintChange = {
    after: result.next.map(({ rootNode }) => rootNode),
    anchor: oldMiddle.at(-1)?.rootNode.nextSibling ?? null,
    before: oldMiddle.map(({ rootNode }) => rootNode),
    from,
    to: from + result.next.length,
  };
  const next = record.segments.slice(0, from);

  next.push(...result.next);
  for (let index = to; index < record.segments.length; index++) {
    const segment = record.segments[index];
    const position = bounds(index);

    segment.start = position.start + delta;
    segment.end = position.end + delta;
    next.push(segment);
  }
  for (let index = 0; index < from; index++) {
    const position = bounds(index);

    next[index].start = position.start;
    next[index].end = position.end;
  }
  record.bindingDirtyFrom = from;
  return {
    ...result,
    next,
    reused: result.reused + from + record.segments.length - to,
    boundaryVisits: plan.boundaryVisits,
  };
};

const reconcileSegments = (
  document: Document,
  previous: SegmentDOMRecord[],
  plan: TextFlowSegmentPlan,
  isLast: boolean,
  paint: TextFlowPaint
) => {
  const recordsByIdentity = new Map<string, SegmentDOMRecord[]>();

  for (const record of previous) {
    const records = recordsByIdentity.get(record.identity) ?? [];

    records.push(record);
    recordsByIdentity.set(record.identity, records);
  }

  const next: SegmentDOMRecord[] = [];
  let changedTextDOM = false;
  let created = 0;
  let reused = 0;

  for (let index = 0; index < plan.segments.length; index++) {
    const segment = plan.segments[index];
    const candidates = recordsByIdentity.get(segment.identity);
    const candidate = candidates?.shift();
    const record =
      candidate &&
      canReuseSegmentRecord(
        candidate,
        segment,
        index,
        plan.segments.length,
        isLast,
        paint
      )
        ? candidate
        : createSegmentRecord(
            document,
            segment,
            index,
            plan.segments.length,
            isLast
          );

    if (record === candidate) {
      reused += 1;
      const changed = updateSegmentRecord(
        record,
        segment,
        index,
        plan.segments.length,
        isLast,
        paint
      );
      changedTextDOM ||= changed;
    } else {
      created += 1;
    }
    next.push(record);
  }

  const nextRootNodes = new Set(next.map(({ rootNode }) => rootNode));
  const removed = previous.reduce(
    (count, record) => count + Number(!nextRootNodes.has(record.rootNode)),
    0
  );
  return { changedTextDOM, created, next, removed, reused };
};

const setTextHostCapability = (host: HTMLSpanElement) => {
  setExpectedAttribute(host, 'data-editor-node', 'text');
  setExpectedAttribute(host, 'data-editor-text-flow-host', 'true');
  setExpectedAttribute(host, 'data-editor-dom-sync', 'true');
  removeExpectedAttribute(host, 'data-editor-dom-sync-reason');
};

const disposeRecord = (
  binding: ReturnType<typeof createPliteNodeFlowRootBinding>,
  record: TextDOMRecord
) => {
  if (record.bound) {
    binding.release(record.nodeKey, record.node);
    record.bound = false;
  }
  releaseDOMTextFlowRecordIndex(binding.node, record.nodeKey);
};

const reconcileTextFlow = ({
  buckets,
  editor,
  entries,
  onBindChange,
  root,
  requireDOMMatch,
  state,
}: {
  buckets: ReadonlyArray<readonly DecorationSlice[]>;
  editor: ReturnType<typeof useEditorContext>;
  entries: readonly EditableTextFlowEntry[];
  onBindChange?: (nodeKey: NodeKey) => void;
  root: HTMLSpanElement;
  requireDOMMatch: boolean;
  state: TextFlowDOMState;
}) => {
  if (
    process.env.NODE_ENV === 'production' &&
    state.records.length === 0 &&
    entries.length === 1 &&
    !root.isConnected
  ) {
    const entry = entries[0];
    const decorations = buckets[0];

    if (
      (!decorations || decorations.length === 0) &&
      entry.node.text.length > 0 &&
      !(entry.isLast && entry.node.text.endsWith('\n'))
    ) {
      const { text } = entry.node;
      const segment = createPlainSegmentRecord(root.ownerDocument, text);
      const { textNode } = segment;

      root.setAttribute('data-editor-node', 'text');
      root.setAttribute('data-editor-text-flow-host', 'true');
      root.setAttribute('data-editor-dom-sync', 'true');
      root.setAttribute('data-editor-node-key', entry.nodeKey);
      root.setAttribute('data-editor-path', entry.path.join(','));
      root.setAttribute('data-editor-string', 'true');
      root.appendChild(textNode);

      const binding =
        state.binding?.node === root
          ? state.binding
          : createPliteNodeFlowRootBinding({
              editor,
              node: root,
              onBindChange,
            });

      state.binding = binding;
      binding.bind(entry.nodeKey, entry.node);

      const record: TextDOMRecord = {
        bound: true,
        decorationIndexByIdentity: null,
        decorations: [],
        isLast: entry.isLast,
        node: entry.node,
        nodeKey: entry.nodeKey,
        path: entry.path,
        segments: [segment],
        shiftAfterSegment: -1,
        shiftDelta: 0,
        text,
      };

      setDOMTextFlowRecordIndex(root, record);
      state.records = [record];
      state.rootNodes = [textNode];
      state.rebuildCount += 1;
      state.reconcileCount += 1;

      return true;
    }
  }

  const reconcileStartedAt = globalThis.performance?.now() ?? 0;
  const paint = readDOMTextFlowPaint(root);
  const rootPaintDirty = state.records.some(
    (record) => paint.getDirtyRange(record) === null
  );
  setTextHostCapability(root);
  const binding =
    state.binding?.node === root
      ? state.binding
      : createPliteNodeFlowRootBinding({ editor, node: root, onBindChange });

  state.binding = binding;
  const initializing = state.records.length === 0;
  const previousByNodeKey = new Map(
    state.records.map((record) => [record.nodeKey, record])
  );
  const next: TextDOMRecord[] = [];
  const recordsToBind: TextDOMRecord[] = [];
  const recordsToIndex: TextDOMRecord[] = [];
  let boundaryVisits = 0;
  let createdSegments = 0;
  let deferredTextChanges = 0;
  let incrementalTextChanges = 0;
  let nextSegmentCount = 0;
  let removedSegments = 0;
  let reusedSegments = 0;
  let requiresSelectionExport = false;
  const previousRecords = state.records;
  const previousRootNodes = state.rootNodes;
  let segmentOrderMayChange = initializing;

  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    const decorations = buckets[index] ?? [];
    let record = previousByNodeKey.get(entry.nodeKey);

    previousByNodeKey.delete(entry.nodeKey);
    if (!record) {
      segmentOrderMayChange = true;
      record = {
        bound: false,
        decorationIndexByIdentity: null,
        decorations,
        isLast: entry.isLast,
        node: entry.node,
        nodeKey: entry.nodeKey,
        path: entry.path,
        segments: [],
        shiftAfterSegment: -1,
        shiftDelta: 0,
        text: entry.node.text,
      };
    }
    let rebuiltSegmentIndex = false;
    const dirtyRange = paint.getDirtyRange(record);
    const reconciledDecorationAttributes =
      dirtyRange === undefined &&
      record.segments.length > 0 &&
      record.text === entry.node.text &&
      record.isLast === entry.isLast &&
      record.decorations !== decorations &&
      reconcileDecorationAttributeChange(record, decorations);

    const insertionResult =
      !reconciledDecorationAttributes &&
      record.segments.length > 0 &&
      record.text.length > 0 &&
      record.text !== entry.node.text &&
      reconcilePureInsertion({
        isLast: entry.isLast,
        nextDecorations: decorations,
        nextText: entry.node.text,
        paint,
        record,
        requireDOMMatch,
      });
    const reconciledInsertion = insertionResult === 'reconciled';
    const deferredInsertion = insertionResult === 'deferred';

    if (reconciledDecorationAttributes) {
      reusedSegments += record.segments.length;
    } else if (reconciledInsertion) {
      incrementalTextChanges += 1;
      reusedSegments += record.segments.length;
    } else if (deferredInsertion) {
      deferredTextChanges += 1;
    } else if (
      record.segments.length === 0 ||
      record.text !== entry.node.text ||
      record.decorations !== decorations ||
      record.isLast !== entry.isLast ||
      dirtyRange !== undefined
    ) {
      if (
        record.segments.length === 0 &&
        decorations.length === 0 &&
        !(entry.isLast && entry.node.text.endsWith('\n'))
      ) {
        record.segments =
          entry.node.text.length === 0
            ? [
                createSegmentRecord(
                  root.ownerDocument,
                  EMPTY_TEXT_FLOW_SEGMENT,
                  0,
                  1,
                  entry.isLast
                ),
              ]
            : [createPlainSegmentRecord(root.ownerDocument, entry.node.text)];
        createdSegments += 1;
        requiresSelectionExport = true;
      } else {
        const segmentResult =
          (record.text.length > 0 && entry.node.text.length > 0
            ? reconcilePaintChange(
                root.ownerDocument,
                record,
                entry.node.text,
                decorations,
                entry.isLast,
                paint
              )
            : null) ??
          (() => {
            const plan = compileImperativeTextFlowSegments(
              entry.node.text,
              decorations
            );

            return {
              ...reconcileSegments(
                root.ownerDocument,
                record.segments,
                plan,
                entry.isLast,
                paint
              ),
              boundaryVisits: plan.boundaryVisits,
            };
          })();

        boundaryVisits += segmentResult.boundaryVisits;
        createdSegments += segmentResult.created;
        removedSegments += segmentResult.removed;
        reusedSegments += segmentResult.reused;
        record.segments = segmentResult.next;
        requiresSelectionExport ||= segmentResult.changedTextDOM;
      }
      record.decorationIndexByIdentity = null;
      record.shiftAfterSegment = -1;
      record.shiftDelta = 0;
      rebuiltSegmentIndex = true;
      segmentOrderMayChange = true;
      state.rebuildCount += 1;
    }
    if (rebuiltSegmentIndex) {
      recordsToIndex.push(record);
    }

    if (!deferredInsertion) {
      const bindingChanged = !record.bound || record.node !== entry.node;
      const pathChanged = !record.path || !samePath(record.path, entry.path);

      if (bindingChanged) {
        if (record.bound) binding.release(record.nodeKey, record.node);
        if (initializing) recordsToBind.push(record);
        else binding.bind(entry.nodeKey, entry.node);
        record.bound = true;
      }
      if (bindingChanged || pathChanged) requiresSelectionExport = true;
      record.decorations = decorations;
      record.isLast = entry.isLast;
      record.node = entry.node;
      record.path = entry.path;
      record.text = entry.node.text;
    }
    nextSegmentCount += record.segments.length;
    next.push(record);
  }

  if (recordsToBind.length > 0) binding.bindAll(recordsToBind);
  if (recordsToIndex.length === 1) {
    setDOMTextFlowRecordIndex(root, recordsToIndex[0]);
  } else if (recordsToIndex.length > 1) {
    setDOMTextFlowRecordIndexes(root, recordsToIndex);
  }

  for (const record of previousByNodeKey.values()) {
    disposeRecord(binding, record);
    segmentOrderMayChange = true;
    requiresSelectionExport = true;
  }

  const recordOrderChanged =
    previousRecords.length !== next.length ||
    previousRecords.some((record, index) => record !== next[index]);
  let nextRootNodes: Node[] | null = null;
  let rootOrderChanged = initializing || rootPaintDirty;

  if (
    !initializing &&
    (rootPaintDirty || segmentOrderMayChange || recordOrderChanged)
  ) {
    nextRootNodes = next.flatMap((record) =>
      record.segments.map(({ rootNode }) => rootNode)
    );
    rootOrderChanged ||=
      previousRootNodes.length !== nextRootNodes.length ||
      previousRootNodes.some((node, index) => node !== nextRootNodes?.[index]);
  }

  const paintChanges = recordsToIndex.flatMap((record) =>
    record.paintChange ? [record.paintChange] : []
  );
  const boundedOrder =
    rootOrderChanged &&
    !initializing &&
    !rootPaintDirty &&
    !recordOrderChanged &&
    paintChanges.length > 0 &&
    paintChanges.length === recordsToIndex.length &&
    paintChanges.every(
      (change) =>
        change.before.every((node) => node.parentNode === root) &&
        (!change.anchor || change.anchor.parentNode === root)
    );

  if (boundedOrder && nextRootNodes) {
    for (const change of paintChanges) {
      const kept = new Set(change.after);

      for (const node of change.before) {
        if (!kept.has(node)) {
          markDOMSyncMutationTarget(root, 'childList');
          node.remove();
          requiresSelectionExport = true;
        }
      }
      let { anchor } = change;

      for (let index = change.after.length - 1; index >= 0; index--) {
        const node = change.after[index];

        if (node.parentNode !== root || node.nextSibling !== anchor) {
          if (node.parentNode) {
            markDOMSyncMutationTarget(node.parentNode, 'childList');
          }
          markDOMSyncMutationTarget(root, 'childList');
          if (anchor) anchor.before(node);
          else root.append(node);
          requiresSelectionExport = true;
        }
        anchor = node;
      }
    }
    state.rootNodes = nextRootNodes;
  }
  if (rootOrderChanged && !boundedOrder) {
    const orderedRootNodes =
      nextRootNodes ??
      next.flatMap((record) => record.segments.map(({ rootNode }) => rootNode));

    if (initializing) {
      const fragment = root.ownerDocument.createDocumentFragment();

      for (const node of orderedRootNodes) fragment.append(node);
      markDOMSyncMutationTarget(root, 'childList');
      root.replaceChildren(fragment);
      requiresSelectionExport = true;
    } else {
      const wanted = new Set(orderedRootNodes);
      let child = root.firstChild;

      while (child) {
        const nextChild = child.nextSibling;

        if (!wanted.has(child)) {
          markDOMSyncMutationTarget(root, 'childList');
          child.remove();
          requiresSelectionExport = true;
        }
        child = nextChild;
      }
      let cursor = root.firstChild;

      for (const node of orderedRootNodes) {
        if (node === cursor) cursor = node.nextSibling;
        else {
          if (node.parentNode) {
            markDOMSyncMutationTarget(node.parentNode, 'childList');
          }
          markDOMSyncMutationTarget(root, 'childList');
          if (cursor) cursor.before(node);
          else root.append(node);
          requiresSelectionExport = true;
        }
      }
    }
    state.rootNodes = orderedRootNodes;
  }

  for (const record of recordsToIndex) {
    if (record.paintChange) {
      paint.markClean(record, record.paintChange.from, record.paintChange.to);
    } else paint.markClean(record);
    record.paintChange = undefined;
  }

  state.records = next;
  const singleRecord = next.length === 1 ? next[0] : null;
  const isPlainSingleSegment =
    singleRecord?.segments.length === 1 &&
    singleRecord.segments[0].decorationRecords.length === 0 &&
    singleRecord.segments[0].rootNode.nodeType === Node.TEXT_NODE;

  syncRecordAttributes(root, next);
  if (isPlainSingleSegment) {
    setExpectedAttribute(root, 'data-editor-string', 'true');
  } else {
    removeExpectedAttribute(root, 'data-editor-string');
  }
  state.deferredTextChangeCount += deferredTextChanges;
  state.incrementalTextChangeCount += incrementalTextChanges;
  state.reconcileCount += 1;
  state.reconcileMs +=
    (globalThis.performance?.now() ?? reconcileStartedAt) - reconcileStartedAt;
  if (process.env.NODE_ENV !== 'production') {
    setExpectedAttribute(
      root,
      'data-editor-text-flow-boundary-visits',
      String(boundaryVisits)
    );
    setExpectedAttribute(
      root,
      'data-editor-text-flow-created-segments',
      String(createdSegments)
    );
    setExpectedAttribute(
      root,
      'data-editor-text-flow-deferred-text-changes',
      String(deferredTextChanges)
    );
    setExpectedAttribute(
      root,
      'data-editor-text-flow-incremental-text-changes',
      String(incrementalTextChanges)
    );
    setExpectedAttribute(
      root,
      'data-editor-text-flow-deferred-text-change-count',
      String(state.deferredTextChangeCount)
    );
    setExpectedAttribute(
      root,
      'data-editor-text-flow-incremental-text-change-count',
      String(state.incrementalTextChangeCount)
    );
    setExpectedAttribute(
      root,
      'data-editor-text-flow-records',
      String(next.length)
    );
    setExpectedAttribute(
      root,
      'data-editor-text-flow-removed-segments',
      String(removedSegments)
    );
    setExpectedAttribute(
      root,
      'data-editor-text-flow-reused-segments',
      String(reusedSegments)
    );
    setExpectedAttribute(
      root,
      'data-editor-text-flow-segments',
      String(nextSegmentCount)
    );
    setExpectedAttribute(
      root,
      'data-editor-text-flow-rebuild-count',
      String(state.rebuildCount)
    );
    setExpectedAttribute(
      root,
      'data-editor-text-flow-reconcile-count',
      String(state.reconcileCount)
    );
    setExpectedAttribute(
      root,
      'data-editor-text-flow-reconcile-ms',
      String(state.reconcileMs)
    );
  }

  return requiresSelectionExport;
};

export type EditableTextFlowHostState = {
  claimedKeys: NodeKey[] | null;
  claimedRuntime: EditableDOMRuntime | null;
  decorationManager: PliteDecorationStore | null;
  editableRuntime: EditableDOMRuntime | null;
  editor: EditorContextValue;
  entries: readonly EditableTextFlowEntry[];
  bindRoot: (node: HTMLSpanElement | null) => void;
  requireDOMMatch: boolean;
  root: HTMLSpanElement | null;
  state: TextFlowDOMState;
  cancelScheduledReconcile?: () => void;
  scheduledRevision?: number;
};

const createEmptyTextFlowDOMState = (): TextFlowDOMState => ({
  binding: null,
  deferredTextChangeCount: 0,
  incrementalTextChangeCount: 0,
  reconcileCount: 0,
  reconcileMs: 0,
  rebuildCount: 0,
  records: [],
  rootNodes: [],
});

const releaseTextFlowNativeClaims = (host: EditableTextFlowHostState) => {
  const { claimedKeys, claimedRuntime } = host;

  if (!claimedKeys || !claimedRuntime) return;
  for (const key of claimedKeys) {
    claimedRuntime.externalText.releaseNativeProjection(key);
  }
  host.claimedKeys = null;
  host.claimedRuntime = null;
};

const acquireTextFlowNativeClaims = (
  host: EditableTextFlowHostState,
  runtime: EditableDOMRuntime | null,
  entries: readonly EditableTextFlowEntry[]
) => {
  releaseTextFlowNativeClaims(host);
  if (!runtime || entries.length === 0) return;

  const keys = new Array<NodeKey>(entries.length);

  for (let i = 0; i < entries.length; i += 1) {
    const key = entries[i].nodeKey;

    keys[i] = key;
    runtime.externalText.acquireNativeProjection(key);
  }
  host.claimedKeys = keys;
  host.claimedRuntime = runtime;
};

const disposeTextFlowHostState = (host: EditableTextFlowHostState) => {
  const { binding } = host.state;

  if (binding) {
    for (const record of host.state.records) {
      disposeRecord(binding, record);
    }
    if (!binding.node.isConnected) {
      binding.node.replaceChildren();
    }
  }
  host.state = createEmptyTextFlowDOMState();
};

export const runTextFlowReconcile = (
  host: EditableTextFlowHostState,
  useDirectEntries: boolean,
  skipOwnedWrapper = false
): void => {
  const { decorationManager, editableRuntime, editor, root } = host;

  if (!root) return;
  if (
    !skipOwnedWrapper &&
    editableRuntime?.deferCompositionDOMWrite(root, () =>
      runTextFlowReconcile(host, false)
    )
  ) {
    if (editableRuntime.compositionLease.protectsDesktopHost(root)) {
      const { records } = host.state;

      for (const record of records) {
        record.path = readPathByNodeKey(editor, record.nodeKey);
      }
      syncRecordAttributes(root, records);
    }
    return;
  }

  let liveEntries: readonly EditableTextFlowEntry[];

  if (useDirectEntries) {
    liveEntries = host.entries;
  } else {
    const resolved: EditableTextFlowEntry[] = [];

    for (const entry of host.entries) {
      const { node, path } = readNodeByKey(editor, entry.nodeKey);

      if (node && path && typeof (node as TextNode).text === 'string') {
        resolved.push({ ...entry, node: node as TextNode, path });
      }
    }
    liveEntries = resolved;
  }

  const buckets = decorationManager?.hasSources()
    ? liveEntries.map(({ nodeKey }) =>
        decorationManager.getNodeSnapshot(nodeKey)
      )
    : [];
  const { requireDOMMatch } = host;

  host.requireDOMMatch = false;
  const runReconcile = () =>
    reconcileTextFlow({
      buckets,
      editor,
      entries: liveEntries,
      onBindChange: editableRuntime?.renderContract.noteBind,
      requireDOMMatch,
      root,
      state: host.state,
    });
  const requiresSelectionExport =
    !skipOwnedWrapper && editableRuntime
      ? editableRuntime.runOwnedDOMMutation('scheduler', runReconcile)
      : runReconcile();

  if (!skipOwnedWrapper && requiresSelectionExport) {
    editableRuntime?.requestSelectionExportAfterDOMCommit();
  }
};

export const createEditableTextFlowHost = (
  editor: EditorContextValue,
  decorationManager: PliteDecorationStore | null,
  editableRuntime: EditableDOMRuntime | null,
  entries: readonly EditableTextFlowEntry[]
): EditableTextFlowHostState => {
  const host: EditableTextFlowHostState = {
    claimedKeys: null,
    claimedRuntime: null,
    decorationManager,
    editableRuntime,
    editor,
    entries,
    bindRoot: (node: HTMLSpanElement | null) => {
      if (host.root === node) return;
      host.root = node;
      if (node) {
        acquireTextFlowNativeClaims(host, host.editableRuntime, host.entries);
      } else {
        host.cancelScheduledReconcile?.();
        host.cancelScheduledReconcile = undefined;
        host.scheduledRevision = (host.scheduledRevision ?? 0) + 1;
        host.editableRuntime?.importUnreadPressBeforeUnmount(null);
        releaseTextFlowNativeClaims(host);
        disposeTextFlowHostState(host);
      }
    },
    requireDOMMatch: false,
    root: null,
    state: createEmptyTextFlowDOMState(),
  };

  return host;
};

export const syncTextFlowHostInputs = (
  host: EditableTextFlowHostState,
  editor: EditorContextValue,
  decorationManager: PliteDecorationStore | null,
  editableRuntime: EditableDOMRuntime | null,
  entries: readonly EditableTextFlowEntry[]
) => {
  host.editor = editor;
  host.decorationManager = decorationManager;
  host.editableRuntime = editableRuntime;
  host.entries = entries;
  if (host.root) {
    acquireTextFlowNativeClaims(host, editableRuntime, entries);
  }
};

export const shiftTextFlowPaths = (
  host: EditableTextFlowHostState,
  editor: EditorContextValue,
  decorationManager: PliteDecorationStore | null,
  editableRuntime: EditableDOMRuntime | null,
  nextEntries: readonly EditableTextFlowEntry[]
): boolean => {
  const { root, state } = host;

  if (!root || state.records.length !== nextEntries.length) {
    return false;
  }

  for (let i = 0; i < nextEntries.length; i += 1) {
    if (state.records[i].nodeKey !== nextEntries[i].nodeKey) {
      return false;
    }
  }

  host.editor = editor;
  host.decorationManager = decorationManager;
  host.editableRuntime = editableRuntime;
  host.entries = nextEntries;

  if (state.records.length === 1) {
    const rec = state.records[0];
    const prevPath = rec.path;
    const singlePath = nextEntries[0].path;

    rec.path = singlePath;

    if (singlePath) {
      const alreadySynced =
        prevPath != null &&
        prevPath.length === singlePath.length &&
        prevPath[0] === singlePath[0] &&
        (prevPath.length === 1 ||
          (prevPath.length === 2 && prevPath[1] === singlePath[1]));

      if (!alreadySynced) {
        const nextAttr =
          singlePath.length === 2
            ? `${singlePath[0]},${singlePath[1]}`
            : singlePath.join(',');

        setExpectedAttribute(root, 'data-editor-path', nextAttr);
      }
    } else {
      removeExpectedAttribute(root, 'data-editor-path');
    }
  } else {
    for (let i = 0; i < nextEntries.length; i += 1) {
      state.records[i].path = nextEntries[i].path;
    }
    syncRecordAttributes(root, state.records);
  }

  return true;
};

export const scheduleImperativeTextFlowReconcile = (
  host: EditableTextFlowHostState,
  isDecorationChange: boolean,
  sync = false
): void => {
  const { editableRuntime, editor, entries, root } = host;

  if (!root) return;

  const isDeferred =
    !!editableRuntime &&
    shouldDeferTextFlowReconcileForNativeInput({
      activeIntent: editableRuntime.inputController.state.activeIntent,
      pendingNativeTextInputRepairPathKey:
        editableRuntime.inputController.state
          .pendingNativeTextInputRepairPathKey,
      receivedUserInput: editableRuntime.receivedUserInput.current,
    });

  if ((isDecorationChange || sync) && !isDeferred) {
    host.scheduledRevision = (host.scheduledRevision ?? 0) + 1;
    host.cancelScheduledReconcile?.();
    host.cancelScheduledReconcile = undefined;
    runTextFlowReconcile(host, false);

    return;
  }

  const nextRevision = (host.scheduledRevision ?? 0) + 1;

  host.scheduledRevision = nextRevision;
  const run = () => {
    if (host.root === root && host.scheduledRevision === nextRevision) {
      runTextFlowReconcile(host, false);
    }
  };

  host.cancelScheduledReconcile?.();
  host.cancelScheduledReconcile = undefined;

  if (!isDecorationChange) {
    let inserted = false;
    const shown = host.state.records.every(({ nodeKey, text }) => {
      const { node } = readNodeByKey(editor, nodeKey);

      if (!node || !NodeApi.isText(node)) return false;
      if (node.text === text) return true;
      inserted = true;

      return (
        !!getPureTextInsertion(text, node.text) &&
        resolveDOMTextFlowRecordDOMText(root, nodeKey) === node.text
      );
    });

    if (shown && inserted) {
      host.requireDOMMatch = true;
      run();

      return;
    }
  }

  if (isDeferred && editableRuntime) {
    host.requireDOMMatch = true;
    recordPliteReactRender({
      id: 'text-flow-schedule-after-native-input',
      kind: 'runtime-time',
    });
    host.cancelScheduledReconcile = editableRuntime.domPhaseScheduler.schedule(
      'dom-write',
      'retained-text-flow-after-native-input',
      run,
      {
        key: `retained-text-flow:${entries[0]?.nodeKey}`,
      }
    );

    return;
  }

  recordPliteReactRender({
    id: 'text-flow-schedule-microtask',
    kind: 'runtime-time',
  });
  queueMicrotask(run);
};

const EditableTextFlowCore = ({
  addEventListener,
  decorationManager,
  editableRuntime,
  editor,
  entries,
}: {
  addEventListener: EditorSelectorContextValue['addEventListener'];
  decorationManager: PliteDecorationStore | null;
  editableRuntime: EditableDOMRuntime | null;
  editor: EditorContextValue;
  entries: readonly EditableTextFlowEntry[];
}) => {
  const [[host, bindRoot]] = useState<
    readonly [EditableTextFlowHostState, (node: HTMLSpanElement | null) => void]
  >(() => {
    const nextHost = createEditableTextFlowHost(
      editor,
      decorationManager,
      editableRuntime,
      entries
    );

    return [nextHost, nextHost.bindRoot];
  });

  recordPliteReactRender({ id: entries[0]?.nodeKey ?? null, kind: 'text' });

  useInsertionEffect(() => {
    acquireTextFlowNativeClaims(host, editableRuntime, entries);

    return () => {
      releaseTextFlowNativeClaims(host);
    };
  }, [editableRuntime, entries, host]);

  useIsomorphicLayoutEffect(() => {
    syncTextFlowHostInputs(
      host,
      editor,
      decorationManager,
      editableRuntime,
      entries
    );
    editableRuntime?.claimReactCommit();
    if (!host.claimedKeys && host.root) {
      acquireTextFlowNativeClaims(host, editableRuntime, entries);
    }

    const entryCount = entries.length;
    const singleKey = entryCount === 1 ? entries[0].nodeKey : null;
    const nodeKeys =
      singleKey !== null ? null : entries.map(({ nodeKey }) => nodeKey);

    if (editableRuntime) {
      for (const entry of entries) {
        editableRuntime.externalText.assertNativeProjection(entry.nodeKey);
      }
    }

    let active = true;
    let cancelScheduledReconcile = () => {};
    let scheduledRevision = 0;
    const indexLagsShownInsert = () => {
      const { root } = host;
      let inserted = false;
      const shown =
        !!root &&
        host.state.records.every(({ nodeKey, text }) => {
          const { node } = readNodeByKey(editor, nodeKey);

          if (!node || !NodeApi.isText(node)) return false;
          if (node.text === text) return true;
          inserted = true;

          return (
            !!getPureTextInsertion(text, node.text) &&
            resolveDOMTextFlowRecordDOMText(root, nodeKey) === node.text
          );
        });

      return shown && inserted;
    };
    const scheduleReconcile = () => {
      scheduledRevision += 1;
      const revision = scheduledRevision;
      const run = () => {
        if (active && revision === scheduledRevision) {
          runTextFlowReconcile(host, false);
        }
      };

      cancelScheduledReconcile();
      cancelScheduledReconcile = () => {};
      if (indexLagsShownInsert()) {
        host.requireDOMMatch = true;
        run();
        return;
      }
      if (
        editableRuntime &&
        shouldDeferTextFlowReconcileForNativeInput({
          activeIntent: editableRuntime.inputController.state.activeIntent,
          pendingNativeTextInputRepairPathKey:
            editableRuntime.inputController.state
              .pendingNativeTextInputRepairPathKey,
          receivedUserInput: editableRuntime.receivedUserInput.current,
        })
      ) {
        host.requireDOMMatch = true;
        recordPliteReactRender({
          id: 'text-flow-schedule-after-native-input',
          kind: 'runtime-time',
        });
        cancelScheduledReconcile = editableRuntime.domPhaseScheduler.schedule(
          'dom-write',
          'retained-text-flow-after-native-input',
          run,
          {
            key: `retained-text-flow:${entries[0]?.nodeKey}`,
          }
        );
        return;
      }

      recordPliteReactRender({
        id: 'text-flow-schedule-microtask',
        kind: 'runtime-time',
      });
      queueMicrotask(run);
    };
    const reconcileDecorationChange = () => {
      if (
        editableRuntime &&
        shouldDeferTextFlowReconcileForNativeInput({
          activeIntent: editableRuntime.inputController.state.activeIntent,
          pendingNativeTextInputRepairPathKey:
            editableRuntime.inputController.state
              .pendingNativeTextInputRepairPathKey,
          receivedUserInput: editableRuntime.receivedUserInput.current,
        })
      ) {
        scheduleReconcile();
        return;
      }

      scheduledRevision += 1;
      cancelScheduledReconcile();
      cancelScheduledReconcile = () => {};
      runTextFlowReconcile(host, false);
    };
    const unsubscribeEditor = addEventListener(scheduleReconcile, {
      nodeKey: singleKey,
      nodeKeys,
      profileId: 'text-flow-retained',
      runtimeEventSource: 'text-flow',
    });
    const unsubscribeSingleDecoration =
      decorationManager && singleKey !== null
        ? decorationManager.subscribeNodeKey(
            singleKey,
            reconcileDecorationChange
          )
        : null;
    const unsubscribeMultiDecorations =
      decorationManager && nodeKeys !== null
        ? [...new Set(nodeKeys)].map((nodeKey) =>
            decorationManager.subscribeNodeKey(
              nodeKey,
              reconcileDecorationChange
            )
          )
        : null;

    runTextFlowReconcile(host, host.state.records.length === 0);

    return () => {
      active = false;
      scheduledRevision += 1;
      cancelScheduledReconcile();
      unsubscribeEditor();
      unsubscribeSingleDecoration?.();
      if (unsubscribeMultiDecorations) {
        for (const unsubscribe of unsubscribeMultiDecorations) {
          unsubscribe();
        }
      }
      releaseTextFlowNativeClaims(host);
    };
  }, [
    addEventListener,
    decorationManager,
    editableRuntime,
    editor,
    entries,
    host,
  ]);

  return (
    <span
      data-editor-text-flow="true"
      ref={bindRoot}
      suppressContentEditableWarning
    />
  );
};

const EditableTextFlowStandalone = ({
  entries,
}: {
  entries: readonly EditableTextFlowEntry[];
}) => {
  const editor = useEditorContext();
  const decorationManager = useDecorationManager();
  const editableRuntime = useContext(EditableDOMRuntimeContext);
  const { addEventListener } = useRequiredEditorSelectorContext();

  return (
    <EditableTextFlowCore
      addEventListener={addEventListener}
      decorationManager={decorationManager}
      editableRuntime={editableRuntime}
      editor={editor}
      entries={entries}
    />
  );
};

export const EditableTextFlow = ({
  entries,
}: {
  entries: readonly EditableTextFlowEntry[];
}) => {
  const env = useContext(EditableBlockEnvContext);

  if (!env) {
    return <EditableTextFlowStandalone entries={entries} />;
  }

  return (
    <EditableTextFlowCore
      addEventListener={env.selectorContext.addEventListener}
      decorationManager={env.decorationStore}
      editableRuntime={env.editableRuntime}
      editor={env.editor}
      entries={entries}
    />
  );
};
