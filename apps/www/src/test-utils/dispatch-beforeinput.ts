const getEditableSelectionRange = (
  editable: HTMLElement
): { readonly range: Range; readonly selection: Selection } | null => {
  const selection = editable.ownerDocument.getSelection();
  if (!selection) return null;
  if (selection.rangeCount > 0) {
    const existing = selection.getRangeAt(0);
    if (editable.contains(existing.startContainer)) {
      return { range: existing, selection };
    }
  }
  const walker = editable.ownerDocument.createTreeWalker(
    editable,
    NodeFilter.SHOW_TEXT
  );
  let lastText: Text | null = null;
  let current = walker.nextNode();
  while (current) {
    lastText = current as Text;
    current = walker.nextNode();
  }
  const range = editable.ownerDocument.createRange();
  if (lastText) {
    range.setStart(lastText, lastText.length);
  } else {
    const block =
      editable.querySelector(
        'p, h1, h2, h3, h4, h5, h6, li, blockquote, pre'
      ) ?? editable;
    range.setStart(block, block.childNodes.length);
  }
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
  return { range, selection };
};

const applyBrowserInsert = (editable: HTMLElement, data: string) => {
  const resolved = getEditableSelectionRange(editable);
  if (!resolved) return;
  const { range, selection } = resolved;
  if (!range.collapsed) {
    range.deleteContents();
  }
  const container = range.startContainer;
  const offset = range.startOffset;
  let textNode: Text;
  let nextOffset: number;

  if (container.nodeType === Node.TEXT_NODE) {
    textNode = container as Text;
    textNode.insertData(offset, data);
    nextOffset = offset + data.length;
  } else {
    const el = container as Element;
    const child = el.childNodes[offset] ?? el.childNodes[offset - 1];
    const target =
      child instanceof Element && child.matches('p, span')
        ? (child.querySelector('span') ?? child)
        : el === editable
          ? (editable.querySelector('span') ??
            editable.querySelector('p') ??
            editable)
          : el;
    const first = target.firstChild;
    if (first && first.nodeType === Node.TEXT_NODE) {
      textNode = first as Text;
      const pos = textNode.length;
      textNode.insertData(pos, data);
      nextOffset = pos + data.length;
    } else {
      textNode = editable.ownerDocument.createTextNode(data);
      if (first && first.nodeName === 'BR' && first instanceof Element) {
        first.replaceWith(textNode);
      } else {
        target.appendChild(textNode);
      }
      nextOffset = data.length;
    }
  }

  const next = editable.ownerDocument.createRange();
  next.setStart(textNode, nextOffset);
  next.collapse(true);
  selection.removeAllRanges();
  selection.addRange(next);
  editable.dispatchEvent(
    new InputEvent('input', {
      bubbles: true,
      data,
      inputType: 'insertText',
    })
  );
};

const applyBrowserDeleteBackward = (editable: HTMLElement) => {
  const resolved = getEditableSelectionRange(editable);
  if (!resolved) return;
  const { range, selection } = resolved;
  if (!range.collapsed) {
    range.deleteContents();
  } else if (
    range.startContainer.nodeType === Node.TEXT_NODE &&
    range.startOffset > 0
  ) {
    const textNode = range.startContainer as Text;
    const nextOffset = range.startOffset - 1;
    textNode.deleteData(nextOffset, 1);
    const next = editable.ownerDocument.createRange();
    next.setStart(textNode, nextOffset);
    next.collapse(true);
    selection.removeAllRanges();
    selection.addRange(next);
  }
  editable.dispatchEvent(
    new InputEvent('input', {
      bubbles: true,
      inputType: 'deleteContentBackward',
    })
  );
};

export const dispatchBeforeInput = (
  editable: HTMLElement,
  init: InputEventInit
): InputEvent => {
  const event = new InputEvent('beforeinput', {
    bubbles: true,
    cancelable: true,
    ...init,
  });
  editable.dispatchEvent(event);
  if (!event.defaultPrevented) {
    if (init.inputType === 'insertText' && typeof init.data === 'string') {
      applyBrowserInsert(editable, init.data);
    } else if (init.inputType === 'deleteContentBackward') {
      applyBrowserDeleteBackward(editable);
    }
  }
  return event;
};
