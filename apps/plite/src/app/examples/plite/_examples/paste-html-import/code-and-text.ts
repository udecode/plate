import { jsx } from 'platejs/hyperscript';

const CODE_LINE_BOUNDARY_TAGS = new Set(['DIV', 'P']);
const CODE_WHITE_SPACE_VALUES = new Set(['pre', 'pre-wrap', 'break-spaces']);

const getGitHubSourceRows = (el: HTMLElement) =>
  Array.from(el.querySelectorAll<HTMLElement>('.blob-code-inner.js-file-line'));

const normalizeCodeText = (text: string) =>
  text.replaceAll('\u00A0', ' ').replace(/\r\n?/g, '\n').replace(/\n+$/g, '');

const isPreservedWhiteSpaceElement = (el: HTMLElement) => {
  if (el.nodeName === 'PRE' || el.nodeName === 'CODE') {
    return true;
  }

  return CODE_WHITE_SPACE_VALUES.has(el.style.whiteSpace.trim().toLowerCase());
};

const shouldPreserveTextNewlines = (node: ChildNode) => {
  let parent = node.parentElement;

  while (parent) {
    if (isPreservedWhiteSpaceElement(parent)) {
      return true;
    }

    if (parent.nodeName === 'BODY') {
      return false;
    }

    parent = parent.parentElement;
  }

  return false;
};

export const normalizeTextNode = (node: ChildNode) => {
  const text = node.textContent ?? '';

  if (shouldPreserveTextNewlines(node)) {
    return text;
  }

  const normalized = text.replace(/\r\n?/g, '\n').replaceAll('\n', '');

  if (node.parentElement?.nodeName === 'LI' && text.includes('\n')) {
    return normalized.trim();
  }

  return normalized;
};

const collectInlineCodeText = (node: ChildNode): string => {
  if (node.nodeType === 3) {
    return node.textContent ?? '';
  }

  if (node.nodeType !== 1) {
    return '';
  }

  const el = node as HTMLElement;

  if (el.nodeName === 'BR') {
    return '\n';
  }

  return Array.from(el.childNodes).map(collectInlineCodeText).join('');
};

const getDirectSourceRows = (el: HTMLElement) =>
  Array.from(el.children).filter((child) =>
    CODE_LINE_BOUNDARY_TAGS.has(child.nodeName)
  );

export const collectCodeSourceText = (el: HTMLElement) => {
  const githubRows = getGitHubSourceRows(el);

  if (githubRows.length > 0) {
    return normalizeCodeText(
      githubRows.map((row) => collectInlineCodeText(row)).join('\n')
    );
  }

  const directRows = getDirectSourceRows(el);

  if (directRows.length > 1) {
    return normalizeCodeText(
      directRows.map((row) => collectInlineCodeText(row)).join('\n')
    );
  }

  return normalizeCodeText(collectInlineCodeText(el));
};

const hasCodeWhiteSpace = (el: HTMLElement) => {
  const whiteSpace = el.style.whiteSpace.trim().toLowerCase();

  return CODE_WHITE_SPACE_VALUES.has(whiteSpace);
};

export const isCodeSourceElement = (el: HTMLElement) => {
  if (getGitHubSourceRows(el).length > 0) {
    return true;
  }

  if (el.nodeName === 'PRE') {
    return true;
  }

  if (el.nodeName === 'CODE') {
    return collectCodeSourceText(el).includes('\n');
  }

  return hasCodeWhiteSpace(el) && getDirectSourceRows(el).length > 1;
};

export const createCodeBlockElement = (text: string) =>
  jsx(
    'element',
    { language: 'text', type: 'code-block' },
    jsx('text', {}, text)
  );
