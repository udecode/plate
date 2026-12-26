import type {
  readBlockTextWithLengths,
  readEditorNodePath,
} from './dom-eval-helpers';
import type { FrameHandle } from './read-frame-budget';

// Self-contained factory embedded into readFrame; keep all helpers inside so
// Playwright serializes it with zero external closures.
export function createFrameDomTools({
  clip,
  key,
  nodeTextChars,
  readBlockText,
  readPath,
}: {
  clip: <T extends string | null>(text: T, chars: number) => T | string;
  key: string;
  nodeTextChars: number;
  readBlockText: typeof readBlockTextWithLengths;
  readPath: typeof readEditorNodePath;
}) {
  const roots: HTMLElement[] = [];

  const collect = (scope: Document | ShadowRoot) => {
    for (const element of scope.querySelectorAll<HTMLElement>('*')) {
      if (element.getAttribute('data-editor') === 'true') roots.push(element);
      if (element.shadowRoot) collect(element.shadowRoot);
    }
  };
  collect(document);

  const elementOf = (node: Node | null | undefined) =>
    node?.nodeType === Node.ELEMENT_NODE
      ? (node as Element)
      : (node?.parentElement ?? null);

  const ownerOf = (node: Node | null) => {
    let current = node;
    while (current) {
      const owner = elementOf(current)?.closest<HTMLElement>(
        '[data-editor="true"]'
      );
      if (owner) return owner;
      current = (current.getRootNode() as Partial<ShadowRoot>).host ?? null;
    }
    return null;
  };

  const describe = (node: Node | null) => {
    const element = elementOf(node);
    if (!element) return null;
    const id = element.id ? `#${clip(element.id, 100)}` : '';
    const testId = clip(element.getAttribute('data-testid'), 100);
    return `${element.localName}${id}${
      testId ? `[data-testid="${testId}"]` : ''
    }`;
  };

  const childPath = (node: Node, root: Node) => {
    const path: number[] = [];
    for (
      let current = node;
      current !== root && current.parentNode;
      current = current.parentNode
    ) {
      path.unshift(
        Array.prototype.indexOf.call(current.parentNode.childNodes, current)
      );
    }
    return path;
  };

  const readNodePath = (
    node: Element | null | undefined,
    root?: Element | null
  ) => {
    if (!node) return null;
    const ownerRoot = root ?? ownerOf(node);
    const handle = ownerRoot
      ? (ownerRoot as unknown as Record<string, FrameHandle | undefined>)[key]
      : undefined;
    const resolved = readPath(node, handle);
    return resolved ? resolved.join(',') : null;
  };

  const point = (node: Node | null, offset: number) => {
    if (!node) return null;
    const owner = ownerOf(node);
    const pathTarget = elementOf(node)?.closest(
      '[data-editor-node-key], [data-editor-path]'
    );
    return {
      editor: owner ? roots.indexOf(owner) : null,
      element: describe(node),
      modelPath: clip(readNodePath(pathTarget, owner), 200),
      nodePath: owner?.contains(node) ? childPath(node, owner) : null,
      nodeType: node.nodeType,
      offset,
      text:
        node.nodeType === Node.TEXT_NODE
          ? clip(node.textContent ?? '', nodeTextChars)
          : null,
    };
  };

  const isLongText = (node: Node | null) =>
    node?.nodeType === Node.TEXT_NODE &&
    (node.textContent ?? '').length > nodeTextChars;

  const handleSelectionIn = (scope: Document | ShadowRoot) => {
    const own = (
      scope as { getSelection?: () => Selection | null }
    ).getSelection?.call(scope);
    return own
      ? {
          selection: own,
          source: scope === document ? 'document' : 'shadow root',
        }
      : { selection: document.getSelection(), source: 'document' };
  };

  const topBlockOf = (node: Node | null, root: HTMLElement) => {
    const block = elementOf(node)?.closest(
      '[data-editor-node-key], [data-editor-path]'
    );
    const path =
      block && ownerOf(block) === root ? readNodePath(block, root) : null;
    const index = path ? Number.parseInt(path, 10) : Number.NaN;
    return Number.isFinite(index) ? index : undefined;
  };

  const readRenderedBlocks = (root: HTMLElement) =>
    Array.from(root.querySelectorAll('[data-editor-node="element"]'))
      .filter((block) => {
        if (ownerOf(block) !== root) return false;
        const path = readNodePath(block, root);
        if (path !== null) return !path.includes(',');
        const parentElement = block.parentElement?.closest(
          '[data-editor-node="element"]'
        );
        return !parentElement || ownerOf(parentElement) !== root;
      })
      .map((block, fallbackIndex) => {
        const path = readNodePath(block, root);
        const parsedIndex = path ? Number.parseInt(path, 10) : fallbackIndex;
        return {
          index: Number.isFinite(parsedIndex) ? parsedIndex : fallbackIndex,
          text: readBlockText(block),
        };
      });

  const readDeepActiveElement = () => {
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement) {
      active = active.shadowRoot.activeElement;
    }
    return active;
  };

  return {
    describe,
    handleSelectionIn,
    isLongText,
    ownerOf,
    point,
    readDeepActiveElement,
    readRenderedBlocks,
    roots,
    topBlockOf,
  };
}
