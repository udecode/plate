import React, {
  type ComponentType,
  type HTMLAttributes,
  type ReactElement,
  type Ref,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import {
  type Descendant,
  type DocumentValue,
  type Editor,
  isElementNode,
  isTextNode,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
} from '../../core';
import { readDOMSelectionRange } from '../../dom';
import { writeDataTransferFragment } from '../../dom/html-clipboard-write';
import { EditorStatic } from '../../static';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

function useLatestRef<T>(value: T): RefObject<T> {
  const ref = useRef(value);
  useIsomorphicLayoutEffect(() => {
    ref.current = value;
  });
  return ref;
}

function assignRef<T>(ref: Ref<T> | undefined, node: T | null): void {
  if (!ref) return;
  if (typeof ref === 'function') ref(node);
  else (ref as { current: T | null }).current = node;
}

/** Props for the read-only EditorPreview renderer component. */
export interface EditorPreviewProps<
  T = unknown,
> extends HTMLAttributes<HTMLDivElement> {
  readonly document?: any;
  readonly editor?: Editor;
  readonly value?: T;
  readonly [key: string]: unknown;
}

function parsePreviewPathAttr(raw: string | null): Path | null {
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

function resolvePreviewNodeAtPath(
  doc: DocumentValue,
  rootName: string,
  path: Path
): Descendant | null {
  let list: readonly Descendant[] =
    rootName !== 'main'
      ? doc.roots && Object.hasOwn(doc.roots, rootName)
        ? doc.roots[rootName]
        : []
      : doc.children;
  let cur: Descendant | undefined;
  for (let i = 0; i < path.length; i += 1) {
    cur = list[path[i]];
    if (!cur) return null;
    if (i < path.length - 1) {
      if (!isElementNode(cur)) return null;
      list = cur.children;
    }
  }
  return cur ?? null;
}

function collectPreviewChildRoots(
  nodes: readonly Descendant[],
  doc: DocumentValue
): Record<string, readonly Descendant[]> | undefined {
  const docRoots = doc.roots;
  if (!docRoots) return undefined;
  let collected: Record<string, readonly Descendant[]> | undefined;
  const visit = (list: readonly Descendant[]) => {
    for (const node of list) {
      if (!isElementNode(node)) continue;
      const rec = node as Record<string, unknown>;
      const refRoots: string[] = [];
      if (typeof rec.childRoot === 'string' && rec.childRoot) {
        refRoots.push(rec.childRoot);
      }
      for (const field of ['childRoots', 'contentRoots'] as const) {
        const map = rec[field];
        if (map && typeof map === 'object' && !Array.isArray(map)) {
          for (const val of Object.values(map as Record<string, unknown>)) {
            if (typeof val === 'string' && val) refRoots.push(val);
          }
        }
      }
      for (const rKey of refRoots) {
        if (
          Object.hasOwn(docRoots, rKey) &&
          !(collected && Object.hasOwn(collected, rKey))
        ) {
          const rNodes = docRoots[rKey];
          if (Array.isArray(rNodes)) {
            collected ??= {};
            collected[rKey] = rNodes;
            visit(rNodes);
          }
        }
      }
      if (node.children.length > 0) visit(node.children);
    }
  };
  visit(nodes);
  return collected;
}

function slicePreviewNodesByRange(
  nodes: readonly Descendant[],
  start: Point,
  end: Point
): readonly Descendant[] {
  const sliceNode = (node: Descendant, path: Path): Descendant | null => {
    if (isTextNode(node)) {
      if (
        pathCompare(path, start.path) < 0 ||
        pathCompare(path, end.path) > 0
      ) {
        return null;
      }
      const from = pathEquals(path, start.path)
        ? Math.max(0, Math.min(start.offset, node.text.length))
        : 0;
      const to = pathEquals(path, end.path)
        ? Math.max(from, Math.min(end.offset, node.text.length))
        : node.text.length;
      return { ...node, text: node.text.slice(from, to) };
    }
    const childrenOut: Descendant[] = [];
    for (let i = 0; i < node.children.length; i += 1) {
      const sliced = sliceNode(node.children[i], [...path, i]);
      if (sliced) childrenOut.push(sliced);
    }
    if (childrenOut.length === 0) return null;
    return { ...node, children: childrenOut };
  };
  const out: Descendant[] = [];
  for (let i = 0; i < nodes.length; i += 1) {
    const sliced = sliceNode(nodes[i], [i]);
    if (sliced) out.push(sliced);
  }
  return out;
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
    return editor.subscribeCommit((commit) => {
      if (commit.docChanged || commit.sessionSwapped) {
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
  const resolvedDoc: DocumentValue | null = (() => {
    void commitTick;
    if (Array.isArray(explicitSource)) {
      return { children: explicitSource as readonly Descendant[] };
    }
    if (
      explicitSource &&
      typeof explicitSource === 'object' &&
      'children' in explicitSource
    ) {
      return explicitSource as DocumentValue;
    }
    if (editor) return editor.read.value();
    return null;
  })();

  const resolvedDocRef = useLatestRef(resolvedDoc);
  const editorRef = useLatestRef(editor);

  useEffect(() => {
    const hostEl = hostRef.current;
    if (!hostEl) return undefined;
    const onCopy = (rawEv: Event) => {
      const ev = rawEv as ClipboardEvent;
      if (
        !ev.clipboardData ||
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
      const domSel = ownerDoc.getSelection();
      const range = readDOMSelectionRange(domSel);
      if (!range) return;
      if (
        !hostEl.contains(range.startContainer) ||
        !hostEl.contains(range.endContainer)
      ) {
        return;
      }

      // Check direct selection of a void element (e.g. range.selectNode(figure)).
      let directVoidEl: HTMLElement | null = null;
      if (
        range.startContainer === range.endContainer &&
        range.startContainer.nodeType === 1 &&
        range.endOffset === range.startOffset + 1
      ) {
        const selectedChild =
          range.startContainer.childNodes[range.startOffset];
        if (
          selectedChild instanceof HTMLElement &&
          selectedChild.getAttribute('data-editor-void') === 'true'
        ) {
          directVoidEl = selectedChild;
        }
      }
      if (!directVoidEl) {
        const commonEl =
          range.commonAncestorContainer instanceof HTMLElement
            ? range.commonAncestorContainer
            : range.commonAncestorContainer.parentElement;
        const ancestorVoid = commonEl?.closest<HTMLElement>(
          '[data-editor-void="true"]'
        );
        if (
          ancestorVoid &&
          hostEl.contains(ancestorVoid) &&
          range.toString().replace(/\uFEFF/g, '').length === 0
        ) {
          directVoidEl = ancestorVoid;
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
          const content = [voidNode];
          const roots = collectPreviewChildRoots(content, doc);
          const payload = roots ? { content, roots } : { content };
          writeDataTransferFragment(ed, ev.clipboardData, {
            content,
            toJSON: () => payload,
          });
          const html = ev.clipboardData.getData('text/html');
          if (html.includes('\uFEFF')) {
            ev.clipboardData.setData('text/html', html.replace(/\uFEFF/g, ''));
          }
          // native-override: write structured editor fragment for copied void element instead of raw browser HTML
          ev.preventDefault();
          return;
        }
      }

      const resolveDomBoundary = (
        container: Node,
        offset: number
      ): { readonly point: Point; readonly rootName: string } | null => {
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
        range.startContainer,
        range.startOffset
      );
      const endResolved = resolveDomBoundary(
        range.endContainer,
        range.endOffset
      );
      if (
        !startResolved ||
        !endResolved ||
        startResolved.rootName !== endResolved.rootName
      ) {
        return;
      }

      const rootNodes =
        startResolved.rootName !== 'main'
          ? doc.roots && Object.hasOwn(doc.roots, startResolved.rootName)
            ? doc.roots[startResolved.rootName]
            : []
          : doc.children;
      const content = slicePreviewNodesByRange(
        rootNodes,
        startResolved.point,
        endResolved.point
      );
      if (content.length === 0) return;
      const roots = collectPreviewChildRoots(content, doc);
      const payload = roots ? { content, roots } : { content };
      writeDataTransferFragment(ed, ev.clipboardData, {
        content,
        toJSON: () => payload,
      });
      const html = ev.clipboardData.getData('text/html');
      if (html.includes('\uFEFF')) {
        ev.clipboardData.setData('text/html', html.replace(/\uFEFF/g, ''));
      }
      const plain = ev.clipboardData.getData('text/plain');
      if (plain.includes('\uFEFF')) {
        ev.clipboardData.setData('text/plain', plain.replace(/\uFEFF/g, ''));
      }
      // native-override: write sanitized editor fragment without zero-width markers instead of raw preview DOM HTML
      ev.preventDefault();
    };
    hostEl.addEventListener('copy', onCopy);
    return () => {
      hostEl.removeEventListener('copy', onCopy);
    };
  }, [editorRef, resolvedDocRef]);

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
  return React.createElement(EditorStatic as ComponentType<any>, {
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
