// Self-contained DOM primitives embedded into serialized Playwright evaluate
// callbacks via composePageEvaluator; keep each function closure-free.

export function readEditorNodePath(
  node: Element | null | undefined,
  handle?: { getPathByNodeKey?: (key: string) => number[] | null }
): number[] | null {
  if (!node) return null;
  const direct = node.getAttribute('data-editor-path');
  if (direct) {
    const path = direct.split(',').map((part) => Number.parseInt(part, 10));
    return path.every(Number.isInteger) ? path : null;
  }
  const nodeKey = node.getAttribute('data-editor-node-key');
  const resolved = nodeKey ? handle?.getPathByNodeKey?.(nodeKey) : null;
  return Array.isArray(resolved) && resolved.every(Number.isInteger)
    ? resolved
    : null;
}

export function readBlockTextWithLengths(block: Element): string {
  const lengthStrings = block.querySelectorAll(
    '[data-editor-string][data-editor-length]'
  );
  let needsTruncate = false;
  for (const str of lengthStrings) {
    const len = Number.parseInt(
      str.getAttribute('data-editor-length') ?? '',
      10
    );
    if (Number.isFinite(len) && (str.textContent ?? '').length > len) {
      needsTruncate = true;
      break;
    }
  }
  const source = needsTruncate ? (block.cloneNode(true) as Element) : block;
  if (needsTruncate) {
    for (const str of source.querySelectorAll(
      '[data-editor-string][data-editor-length]'
    )) {
      const len = Number.parseInt(
        str.getAttribute('data-editor-length') ?? '',
        10
      );
      if (Number.isFinite(len)) {
        str.textContent = (str.textContent ?? '').slice(0, len);
      }
    }
  }
  return (source.textContent ?? '').replaceAll('\uFEFF', '');
}

export function htmlToPlainText(
  doc: Document | null | undefined,
  html?: string | null,
  text?: string
): string {
  if (text !== undefined) return text;
  if (!html) return '';
  const container = (doc ?? document).createElement('div');
  container.innerHTML = html;
  return container.textContent ?? '';
}

export async function dispatchPasteEvents(
  element: HTMLElement,
  payload: { fragment?: string | null; html?: string | null; plain: string }
): Promise<void> {
  const data = new DataTransfer();
  if (payload.html) data.setData('text/html', payload.html);
  if (payload.fragment) {
    data.setData('application/x-editor-fragment', payload.fragment);
  }
  data.setData('text/plain', payload.plain);

  const event = new ClipboardEvent('paste', {
    bubbles: true,
    cancelable: true,
  });
  Object.defineProperty(event, 'clipboardData', { value: data });

  // An uncanceled paste continues as beforeinput, where Chromium and Firefox
  // editors apply rich content; untrusted events have no default action.
  if (element.dispatchEvent(event)) {
    const input = new InputEvent('beforeinput', {
      bubbles: true,
      cancelable: true,
      inputType: 'insertFromPaste',
    });
    Object.defineProperty(input, 'dataTransfer', { value: data });
    element.dispatchEvent(input);
  }
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}
