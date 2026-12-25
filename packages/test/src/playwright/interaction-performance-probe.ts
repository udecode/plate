import type {
  InternalTrustedTypingRow,
  TrustedTypingHandle,
  TrustedTypingProbe,
} from './interaction-performance-types';

export type {
  InternalTrustedTypingRow,
  TrustedTypingProbe,
  TrustedTypingResult,
  TrustedTypingRow,
} from './interaction-performance-types';

// Playwright serializes this function into the page, so it uses nothing from module scope.
export const installTrustedTypingProbe = (
  element: Element,
  { handleKey, probeKey }: { handleKey: string; probeKey: string }
): void => {
  const handle = (element as unknown as Record<string, unknown>)[handleKey] as
    | TrustedTypingHandle
    | undefined;

  const pathsEqual = (left: readonly number[], right: readonly number[]) =>
    left.length === right.length &&
    left.every((part, index) => part === right[index]);

  const readModelText = (path: readonly number[]) =>
    handle?.getText(path) ?? null;

  const readTextHostPath = (textHost: Element | null | undefined) => {
    if (!textHost) return null;
    const direct = textHost.getAttribute('data-editor-path');
    if (direct) return direct;
    const nodeKey = textHost.getAttribute('data-editor-node-key');
    const resolved = nodeKey ? handle?.getPathByNodeKey?.(nodeKey) : null;
    return Array.isArray(resolved) ? resolved.join(',') : null;
  };

  const readDOMText = (path: readonly number[]) => {
    const nodeKey = handle?.getNodeKey(path);
    if (!nodeKey) return null;
    const textHosts = Array.from(
      element.querySelectorAll<HTMLElement>(
        `[data-editor-node="text"][data-editor-node-key="${CSS.escape(nodeKey)}"]`
      )
    );

    if (textHosts.length === 0) return null;

    return textHosts
      .flatMap((textHost) => {
        const leaves = Array.from(
          textHost.querySelectorAll<HTMLElement>('[data-editor-leaf]')
        ).filter(
          (leaf) => leaf.closest('[data-editor-node="text"]') === textHost
        );
        return (leaves.length ? leaves : [textHost]).map((leaf) => {
          const walker = element.ownerDocument.createTreeWalker(
            leaf,
            NodeFilter.SHOW_TEXT
          );
          let visibleText = '';
          let current: Node | null;
          while ((current = walker.nextNode())) {
            if (
              current.parentElement?.closest('[data-editor-node="text"]') ===
              textHost
            ) {
              visibleText += current.textContent ?? '';
            }
          }
          return {
            start: Number(leaf.getAttribute('data-editor-leaf-start') ?? 0),
            text: visibleText,
          };
        });
      })
      .sort((left, right) => left.start - right.start)
      .map((leaf) => leaf.text)
      .join('')
      .replaceAll('\uFEFF', '');
  };

  const getLatestTraceFrameId = () =>
    (handle?.getKernelTrace() ?? []).reduce(
      (latest, entry) => Math.max(latest, entry.frameId ?? -1),
      -1
    );

  const resolveDOMPoint = (container: Node, offset: number) => {
    const readHost = (node: Node) => {
      const anchor =
        node.nodeType === Node.ELEMENT_NODE
          ? (node as Element)
          : node.parentElement;
      return {
        anchor,
        textHost: anchor?.closest<HTMLElement>('[data-editor-node="text"]'),
      };
    };

    let resolvedContainer = container;
    let resolvedOffset = offset;
    let { anchor: anchorElement, textHost } = readHost(resolvedContainer);

    if (!textHost && resolvedContainer.nodeType === Node.ELEMENT_NODE) {
      const children = resolvedContainer.childNodes;
      const scanChildren = (
        nodes: NodeListOf<ChildNode>,
        start: number,
        toEnd: boolean
      ): { container: Node; offset: number } | null => {
        const step = toEnd ? -1 : 1;
        for (let i = start; i >= 0 && i < nodes.length; i += step) {
          const hit = descend(nodes[i], toEnd);
          if (hit) return hit;
        }
        return null;
      };
      const descend = (
        node: Node | undefined,
        toEnd: boolean
      ): { container: Node; offset: number } | null => {
        if (!node) return null;
        if (node.nodeType === Node.TEXT_NODE) {
          const parentTextHost = node.parentElement?.closest<HTMLElement>(
            '[data-editor-node="text"]'
          );
          if (parentTextHost && element.contains(parentTextHost)) {
            return {
              container: node,
              offset: toEnd ? (node.textContent?.length ?? 0) : 0,
            };
          }
          return null;
        }
        if (node.nodeType === Node.ELEMENT_NODE) {
          const kids = node.childNodes;
          const hit = scanChildren(kids, toEnd ? kids.length - 1 : 0, toEnd);
          if (hit) return hit;
          if (
            (node as Element).matches('[data-editor-node="text"]') &&
            element.contains(node)
          ) {
            return {
              container: node,
              offset: toEnd ? kids.length : 0,
            };
          }
        }
        return null;
      };

      const boundary =
        scanChildren(children, resolvedOffset, false) ??
        scanChildren(
          children,
          Math.min(resolvedOffset - 1, children.length - 1),
          true
        );
      if (boundary) {
        resolvedContainer = boundary.container;
        resolvedOffset = boundary.offset;
        ({ anchor: anchorElement, textHost } = readHost(resolvedContainer));
      }
    }

    const leaf = anchorElement?.closest<HTMLElement>('[data-editor-leaf]');
    const path = readTextHostPath(textHost)
      ?.split(',')
      .map((part) => Number.parseInt(part, 10));

    if (
      !textHost ||
      !element.contains(textHost) ||
      !path?.every(Number.isFinite)
    ) {
      return null;
    }
    const range = element.ownerDocument.createRange();

    range.selectNodeContents(leaf ?? textHost);
    range.setEnd(resolvedContainer, resolvedOffset);

    return {
      offset:
        Number(leaf?.getAttribute('data-editor-leaf-start') ?? 0) +
        range.toString().replaceAll('\uFEFF', '').length,
      path,
    };
  };

  const leafCount = (block: readonly number[]) => {
    for (let count = 0; ; count += 1) {
      if (!handle?.getNodeKey([...block, count])) return count;
    }
  };

  const readModelBlock = (block: readonly number[]) =>
    Array.from(
      { length: leafCount(block) },
      (_, index) => readModelText([...block, index]) ?? ''
    ).join('');

  const readDOMBlock = (block: readonly number[]) => {
    const texts = Array.from({ length: leafCount(block) }, (_, index) =>
      readDOMText([...block, index])
    );

    return texts.includes(null) ? null : texts.join('');
  };

  // Typing can open a leaf of its own, as a suggested letter does, so rows
  // compare a block's text and offsets, not one leaf's.
  const toBlockPoint = (point: { offset: number; path: readonly number[] }) => {
    const block = point.path.slice(0, -1);
    const leaf = point.path.at(-1) ?? 0;
    let { offset } = point;

    for (let index = 0; index < leaf; index++) {
      offset += readModelText([...block, index])?.length ?? 0;
    }

    return { block, offset };
  };

  const insertionIsExact = (row: InternalTrustedTypingRow) => {
    if (
      !row.expectedText ||
      row.offset == null ||
      !row.path ||
      !row.block ||
      row.blockOffset == null
    ) {
      return false;
    }

    const rowPath = row.path;
    const rowBlock = row.block;

    row.observedDOMText = readDOMBlock(rowBlock);
    const modelText = readModelBlock(rowBlock);
    const selection = handle?.getSelection();
    const kernelTrace = handle?.getKernelTrace() ?? [];
    const runtimeEvent = kernelTrace.findLast(
      (entry) =>
        entry.frameId != null &&
        entry.frameId > row.traceStartFrameId &&
        entry.eventFamily === 'beforeinput' &&
        entry.command?.kind === 'insert-text' &&
        entry.command.text === row.key &&
        entry.selectionBefore?.kind === 'text' &&
        entry.selectionBefore.anchor.root === row.root &&
        entry.selectionBefore.focus.root === row.root &&
        pathsEqual(entry.selectionBefore.anchor.path, rowPath) &&
        pathsEqual(entry.selectionBefore.focus.path, rowPath) &&
        entry.selectionBefore.anchor.offset === row.offset &&
        entry.selectionBefore.focus.offset === row.offset
    );
    const nextOffset = row.blockOffset + row.key.length;
    const atInsertion = (
      point: { offset: number; path: readonly number[] } | null
    ) => {
      const at = point && toBlockPoint(point);

      return Boolean(
        at && pathsEqual(at.block, rowBlock) && at.offset === nextOffset
      );
    };
    const selectionRoot = element.getRootNode() as Document | ShadowRoot;
    const native =
      'getSelection' in selectionRoot
        ? selectionRoot.getSelection()
        : element.ownerDocument.getSelection();
    const anchor = native?.anchorNode
      ? resolveDOMPoint(native.anchorNode, native.anchorOffset)
      : null;
    const focus = native?.focusNode
      ? resolveDOMPoint(native.focusNode, native.focusOffset)
      : null;
    row.domSelectionInsertionMatched = Boolean(
      native?.isCollapsed &&
      atInsertion(anchor) &&
      atInsertion(focus) &&
      selectionRoot.activeElement === element
    );

    row.inputOwnership = runtimeEvent?.ownership;
    row.runtimeTargetMatched = runtimeEvent != null;
    row.domTextInsertionMatched = row.observedDOMText === row.expectedText;
    row.modelTextInsertionMatched =
      modelText === row.expectedText &&
      selection != null &&
      selection.anchor.root === row.root &&
      selection.focus.root === row.root &&
      atInsertion(selection.anchor) &&
      atInsertion(selection.focus);

    return Boolean(
      runtimeEvent &&
      row.domTextInsertionMatched &&
      row.modelTextInsertionMatched &&
      row.domSelectionInsertionMatched
    );
  };

  const describeDOMTextHosts = () =>
    Array.from(
      element.ownerDocument.querySelectorAll<HTMLElement>(
        '[data-editor-node="text"]'
      )
    ).map((textHost) => ({
      editorRootId:
        textHost.closest('[data-editor]')?.getAttribute('id') ?? null,
      insideMeasuredRoot: element.contains(textHost),
      nodeKey: textHost.getAttribute('data-editor-node-key'),
      path: readTextHostPath(textHost),
      text: textHost.textContent?.replaceAll('\uFEFF', '') ?? null,
    }));

  const probe: TrustedTypingProbe = {
    describeDOMTextHosts,
    getLatestTraceFrameId,
    getRecentKernelTrace: (limit) =>
      handle?.getKernelTrace().slice(-limit) ?? [],
    getSelection: () => handle?.getSelection() ?? null,
    getSelectionRoot: () => handle?.getSelectionRoot?.(),
    insertionIsExact,
    pathsEqual,
    readModelBlock,
    resolveDOMPoint,
    toBlockPoint,
  };

  (globalThis as Record<string, unknown>)[probeKey] = probe;
};
