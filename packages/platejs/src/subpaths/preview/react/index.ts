import React, {
  type ComponentType,
  type HTMLAttributes,
  type ReactElement,
  type Ref,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

import {
  type DocumentJSON,
  type Editor,
  hasEdits,
  isElementNode,
  isTextNode,
  type NodeJSON,
  sliceOf,
  valueOf,
} from '../../../core';
import { writeDataTransferFragment } from '../../../dom';
import { EditorStatic } from '../../../static';

/** Props for the read-only EditorPreview renderer component. */
export interface EditorPreviewProps<
  T = unknown,
> extends HTMLAttributes<HTMLDivElement> {
  readonly document?: DocumentJSON;
  readonly editor?: Editor;
  readonly root?: string;
  readonly value?: T;
  readonly [key: string]: unknown;
}

function assignRef<T>(ref: Ref<T> | undefined, value: T): void {
  if (typeof ref === 'function') {
    ref(value);
  } else if (ref && typeof ref === 'object' && 'current' in ref) {
    (ref as { current: T }).current = value;
  }
}

function parsePreviewPathAttr(raw: string | null): readonly number[] | null {
  if (!raw) return null;
  const parts = raw.split(',');
  const out: number[] = [];
  for (const part of parts) {
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0) return null;
    out.push(n);
  }
  return out.length > 0 ? out : null;
}

function compareIndexPaths(a: readonly number[], b: readonly number[]): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return a.length - b.length;
}

function sameIndexPaths(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function getDocRootChildren(
  doc: DocumentJSON,
  rootName: string
): readonly NodeJSON[] {
  if (rootName === 'main') return doc.children;
  return doc.roots && Object.hasOwn(doc.roots, rootName)
    ? (doc.roots[rootName] ?? [])
    : [];
}

function resolvePreviewNodeAtPath(
  doc: DocumentJSON,
  rootName: string,
  path: readonly number[]
): NodeJSON | null {
  let list: readonly NodeJSON[] = getDocRootChildren(doc, rootName);
  let current: NodeJSON | null = null;
  for (const idx of path) {
    const next = list[idx];
    if (!next) return null;
    current = next;
    list = isElementNode(next) ? next.children : [];
  }
  return current;
}

interface PreviewPoint {
  readonly offset: number;
  readonly path: readonly number[];
}

function slicePreviewNodesByRange(
  nodes: readonly NodeJSON[],
  start: PreviewPoint,
  end: PreviewPoint
): readonly NodeJSON[] {
  const sliceNode = (
    node: NodeJSON,
    path: readonly number[]
  ): NodeJSON | null => {
    if (isTextNode(node)) {
      if (
        compareIndexPaths(path, start.path) < 0 ||
        compareIndexPaths(path, end.path) > 0
      ) {
        return null;
      }
      const from = sameIndexPaths(path, start.path)
        ? Math.max(0, Math.min(start.offset, node.text.length))
        : 0;
      const to = sameIndexPaths(path, end.path)
        ? Math.max(from, Math.min(end.offset, node.text.length))
        : node.text.length;
      return { ...node, text: node.text.slice(from, to) };
    }
    const childrenOut: NodeJSON[] = [];
    for (let i = 0; i < node.children.length; i += 1) {
      const child = node.children[i];
      if (!child) continue;
      const sliced = sliceNode(child, [...path, i]);
      if (sliced) childrenOut.push(sliced);
    }
    if (childrenOut.length === 0) return null;
    return { ...node, children: childrenOut };
  };
  const out: NodeJSON[] = [];
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (!node) continue;
    const sliced = sliceNode(node, [i]);
    if (sliced) out.push(sliced);
  }
  return out;
}

function readSelectionEndpoints(ownerDoc: Document): {
  readonly endContainer: Node;
  readonly endOffset: number;
  readonly startContainer: Node;
  readonly startOffset: number;
} | null {
  const domSel = ownerDoc.getSelection();
  if (
    !domSel ||
    domSel.isCollapsed ||
    !domSel.anchorNode ||
    !domSel.focusNode
  ) {
    return null;
  }
  const { anchorNode, anchorOffset, focusNode, focusOffset } = domSel;
  if (anchorNode === focusNode) {
    return anchorOffset <= focusOffset
      ? {
          endContainer: focusNode,
          endOffset: focusOffset,
          startContainer: anchorNode,
          startOffset: anchorOffset,
        }
      : {
          endContainer: anchorNode,
          endOffset: anchorOffset,
          startContainer: focusNode,
          startOffset: focusOffset,
        };
  }
  const pos = anchorNode.compareDocumentPosition(focusNode);
  const backward = Boolean(pos & 2);
  return backward
    ? {
        endContainer: anchorNode,
        endOffset: anchorOffset,
        startContainer: focusNode,
        startOffset: focusOffset,
      }
    : {
        endContainer: focusNode,
        endOffset: focusOffset,
        startContainer: anchorNode,
        startOffset: anchorOffset,
      };
}

/** Renders a static, non-editable preview of a Plate document value or editor. */
export function EditorPreview<T = unknown>({
  children,
  className,
  document: docProp,
  editor,
  ref,
  root,
  value,
  ...props
}: EditorPreviewProps<T>): ReactElement {
  const hasExplicitDoc = value !== undefined || docProp !== undefined;
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [commitTick, bumpCommit] = useState(0);
  useEffect(() => {
    if (!editor || hasExplicitDoc) return undefined;
    return editor.subscribe((receipt) => {
      if (hasEdits(receipt)) {
        bumpCommit((n) => n + 1);
      }
    });
  }, [editor, hasExplicitDoc]);

  const setHostRef = useCallback(
    (node: HTMLDivElement | null) => {
      hostRef.current = node;
      assignRef(ref as Ref<HTMLDivElement> | undefined, node);
    },
    [ref]
  );

  const explicitSource = value ?? docProp;
  const resolvedDoc: DocumentJSON | null = (() => {
    void commitTick;
    if (Array.isArray(explicitSource)) {
      return { children: explicitSource as readonly NodeJSON[] };
    }
    if (
      explicitSource &&
      typeof explicitSource === 'object' &&
      'children' in explicitSource
    ) {
      return explicitSource;
    }
    if (editor) return valueOf(editor);
    return null;
  })();

  const resolvedDocRef = useRef(resolvedDoc);
  const editorRef = useRef(editor);
  useEffect(() => {
    resolvedDocRef.current = resolvedDoc;
    editorRef.current = editor;
  }, [editor, resolvedDoc]);

  useEffect(() => {
    const hostEl = hostRef.current;
    if (!hostEl) return undefined;
    const onCopy = (rawEv: Event) => {
      const ev = rawEv as ClipboardEvent;
      const { clipboardData } = ev;
      if (
        !clipboardData ||
        (ev.target as Element | null)?.closest?.(
          'input, textarea, select, [contenteditable="true"]'
        )
      ) {
        return;
      }
      const ed = editorRef.current;
      const doc = resolvedDocRef.current;
      if (!ed || !doc) return;
      const ownerDoc = hostEl.ownerDocument;
      const endpoints = readSelectionEndpoints(ownerDoc);
      if (!endpoints) return;
      if (
        !hostEl.contains(endpoints.startContainer) ||
        !hostEl.contains(endpoints.endContainer)
      ) {
        return;
      }

      const writePreviewCopy = (content: readonly NodeJSON[]) => {
        writeDataTransferFragment(ed, clipboardData, sliceOf(content));
        // native-override: static preview writes structured Plate fragment to clipboardData directly
        ev.preventDefault();
      };

      let directVoidEl: HTMLElement | null = null;
      if (
        endpoints.startContainer === endpoints.endContainer &&
        endpoints.startContainer.nodeType === 1 &&
        endpoints.endOffset === endpoints.startOffset + 1
      ) {
        const selectedChild =
          endpoints.startContainer.childNodes[endpoints.startOffset];
        if (
          selectedChild instanceof HTMLElement &&
          selectedChild.getAttribute('data-editor-void') === 'true'
        ) {
          directVoidEl = selectedChild;
        }
      }

      if (directVoidEl) {
        const voidPath = parsePreviewPathAttr(
          directVoidEl.getAttribute('data-editor-path')
        );
        const voidRoot =
          directVoidEl.getAttribute('data-editor-root') ?? 'main';
        const voidNode = voidPath
          ? resolvePreviewNodeAtPath(doc, voidRoot, voidPath)
          : null;
        if (voidNode) {
          writePreviewCopy([voidNode]);
          return;
        }
      }

      const resolveDomBoundary = (
        container: Node,
        offset: number
      ): { readonly point: PreviewPoint; readonly rootName: string } | null => {
        const el =
          container instanceof Element ? container : container.parentElement;
        const textOwner = el?.closest<HTMLElement>(
          '[data-editor-node="text"][data-editor-path]'
        );
        if (!textOwner || !hostEl.contains(textOwner)) return null;
        const p = parsePreviewPathAttr(
          textOwner.getAttribute('data-editor-path')
        );
        if (!p) return null;
        const rootName = textOwner.getAttribute('data-editor-root') ?? 'main';
        const leaf = resolvePreviewNodeAtPath(doc, rootName, p);
        if (!leaf || !isTextNode(leaf)) return null;
        const marker = el?.closest<HTMLElement>('[data-editor-string]');
        if (!marker) return null;
        const start = Number(marker.dataset.editorStart);
        const end = Number(marker.dataset.editorEnd);
        if (
          !Number.isInteger(start) ||
          !Number.isInteger(end) ||
          start < 0 ||
          end < start ||
          end > leaf.text.length ||
          marker.textContent !== (leaf.text.slice(start, end) || '\uFEFF')
        ) {
          return null;
        }
        const measure = ownerDoc.createRange();
        measure.setStart(marker, 0);
        measure.setEnd(container, offset);
        const modelOffset =
          start + measure.toString().replace(/\uFEFF/g, '').length;
        return { point: { offset: modelOffset, path: p }, rootName };
      };

      const startResolved = resolveDomBoundary(
        endpoints.startContainer,
        endpoints.startOffset
      );
      const endResolved = resolveDomBoundary(
        endpoints.endContainer,
        endpoints.endOffset
      );
      if (
        !startResolved ||
        !endResolved ||
        startResolved.rootName !== endResolved.rootName
      ) {
        return;
      }

      const content = slicePreviewNodesByRange(
        getDocRootChildren(doc, startResolved.rootName),
        startResolved.point,
        endResolved.point
      );
      if (content.length === 0) return;
      writePreviewCopy(content);
    };
    hostEl.addEventListener('copy', onCopy);
    return () => {
      hostEl.removeEventListener('copy', onCopy);
    };
  }, []);

  const base = {
    ...props,
    className,
    'data-editor': 'true',
    'data-editor-preview': 'true',
    ref: setHostRef,
  };
  if (children !== undefined) {
    return React.createElement('div', base, children);
  }
  if (!explicitSource && !editor) {
    return React.createElement('div', base);
  }
  const StaticComp = EditorStatic as unknown as ComponentType<
    Record<string, unknown>
  >;
  return React.createElement(StaticComp, {
    ...base,
    includeStringSpan: true,
    ...(explicitSource !== undefined
      ? Array.isArray(explicitSource)
        ? { value: explicitSource }
        : { document: explicitSource }
      : {}),
    ...(editor ? { editor } : {}),
    ...(typeof root === 'string' ? { root } : {}),
  });
}
