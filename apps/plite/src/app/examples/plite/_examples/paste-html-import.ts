import {
  ContentSlice,
  type PluginDataTransferFormatDeclaration,
  dataTransferFormatFacet,
  definePlugin,
  provide,
  schema,
  schemaContribution,
} from 'platejs';
import { jsx } from 'platejs/hyperscript';

import { parseExampleHtml } from './parse-html';
import {
  type DeserializedChild,
  type DeserializedResult,
  ELEMENT_TAGS,
  IGNORED_TAGS,
  LIST_STRUCTURE_TAGS,
  LIST_TEXT_BOUNDARY_TAGS,
  applyTextAttributes,
  getStyledTextAttributes,
  getTextTagAttributes,
  isDescendant,
} from './paste-html-import/attributes';
import {
  collectCodeSourceText,
  createCodeBlockElement,
  isCodeSourceElement,
  normalizeTextNode,
} from './paste-html-import/code-and-text';
import {
  getCommentBoundedFragmentRoot,
  getMeaningfulChildren,
  isOnlyLineBreakChildren,
  isTopLevelBlock,
  normalizeBodyFragment,
  normalizeInlineChildren,
  normalizeMixedBlockChildren,
} from './paste-html-import/fragment';

export const isPlainTextClipboardHtml = (html: string, text: string) => {
  if (!text || html === text) {
    return !!text;
  }

  const parsed = parseExampleHtml(html);

  return parsed.body.textContent === text && parsed.body.children.length === 0;
};

const deserializeChild = (
  child: ChildNode,
  index: number,
  siblings: ChildNode[],
  parentNodeName: string
): DeserializedChild[] => {
  const value = deserialize(child);
  const values = Array.isArray(value) ? value : value == null ? [] : [value];
  const meaningfulValues = getMeaningfulChildren(values);

  if (
    child.nodeType === 1 &&
    parentNodeName === 'LI' &&
    LIST_TEXT_BOUNDARY_TAGS.has(child.nodeName) &&
    (index > 0 || index < siblings.length - 1)
  ) {
    if (
      meaningfulValues.length > 0 &&
      meaningfulValues.every(isTopLevelBlock)
    ) {
      return meaningfulValues;
    }

    return [
      jsx('element', { type: 'paragraph' }, normalizeInlineChildren(values)),
    ];
  }

  return values;
};

export const deserialize = (
  el: HTMLElement | ChildNode
): DeserializedResult => {
  if (el.nodeType === 3) {
    return normalizeTextNode(el);
  }
  if (el.nodeType !== 1) {
    return null;
  }
  if (el.nodeName === 'BR') {
    return '\n';
  }

  const { nodeName } = el;
  if (IGNORED_TAGS.has(nodeName)) {
    return null;
  }

  if (isCodeSourceElement(el as HTMLElement)) {
    return createCodeBlockElement(collectCodeSourceText(el as HTMLElement));
  }

  let parent = el;

  if (
    nodeName === 'PRE' &&
    el.childNodes[0] &&
    el.childNodes[0].nodeName === 'CODE'
  ) {
    parent = el.childNodes[0];
  }
  const childNodes = Array.from(parent.childNodes);
  let children = childNodes
    .flatMap((child, index) =>
      deserializeChild(child, index, childNodes, parent.nodeName)
    )
    .filter((child) => child != null);

  if (children.length === 0) {
    children = [{ text: '' }];
  }

  children = applyTextAttributes(children, {
    ...getTextTagAttributes(nodeName, el as HTMLElement),
    ...getStyledTextAttributes(el as HTMLElement),
  });

  if (nodeName === 'P') {
    if (children.length === 1 && children[0] === '\n') {
      children = [{ text: '' }];
    }

    const meaningfulChildren = getMeaningfulChildren(children);

    if (meaningfulChildren.some(isTopLevelBlock)) {
      return normalizeMixedBlockChildren(children);
    }
  }

  if (nodeName === 'DIV') {
    if (isOnlyLineBreakChildren(children)) {
      return jsx('element', { type: 'paragraph' }, jsx('text', {}, ''));
    }

    return jsx('fragment', {}, normalizeBodyFragment(children));
  }

  if (el.nodeName === 'BODY') {
    return jsx('fragment', {}, normalizeBodyFragment(children));
  }

  if (LIST_STRUCTURE_TAGS.has(nodeName)) {
    children = getMeaningfulChildren(children);

    if (children.length === 0) {
      children = [{ text: '' }];
    }

    if (nodeName === 'LI') {
      children = normalizeMixedBlockChildren(children);
    }
  }

  const attrs = ELEMENT_TAGS[nodeName]?.(el as HTMLElement);

  if (attrs) {
    return jsx('element', attrs, children);
  }

  return children;
};

export const html = () =>
  definePlugin({
    key: 'pasteHtml',
    build: () => [
      provide(dataTransferFormatFacet, {
        accept: ({
          data,
          snapshot,
        }: {
          readonly data: string;
          readonly snapshot: DataTransfer;
        }) => {
          const text = snapshot.types.includes('text/plain')
            ? snapshot.getData('text/plain')
            : '';

          // Prediction/autocorrect paste can carry plain text as identical or wrapper-only HTML.
          return !isPlainTextClipboardHtml(data, text);
        },
        decode: ({ data }: { readonly data: string }) => {
          const parsed = parseExampleHtml(data);
          const deserialized = deserialize(
            getCommentBoundedFragmentRoot(parsed.body)
          );
          const fragment = (
            Array.isArray(deserialized)
              ? deserialized
              : deserialized == null
                ? []
                : [deserialized]
          ).filter(isDescendant);

          return ContentSlice.closed(fragment);
        },
        mimeType: 'text/html',
        scope: 'document',
      } as unknown as PluginDataTransferFormatDeclaration),
      schemaContribution(
        {
          elements: {
            image: { void: 'block' },
            link: {
              content: schema.content.text({ default: 'text', min: 1 }),
              inline: true,
            },
          },
        },
        'pasteHtml'
      ),
    ],
  });
