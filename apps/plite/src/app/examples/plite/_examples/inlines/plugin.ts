import isUrl from 'is-url';
import {
  InsertData,
  InsertText,
  definePlugin,
  type Descendant,
  type Transaction,
  override,
  schema,
  schemaContribution,
  isElementNode,
  rangeIsCollapsed,
  nodesInsert,
  nodesSome,
  nodesUnwrap,
  nodesWrap,
  selectionCollapse,
  selectionGet,
  selectionMove,
  textInsert,
} from 'platejs';
import type { Editor } from 'platejs/react';

import type { ButtonElement, LinkElement } from '../custom-types.d';

const URL_TEXT_PATTERN = /https?:\/\/[^\s]+/gi;
const URL_TRAILING_PUNCTUATION_PATTERN = /[.,!?;:]+$/;

const trimUrlPunctuation = (text: string) => {
  const suffix = text.match(URL_TRAILING_PUNCTUATION_PATTERN)?.[0] ?? '';

  if (!suffix) {
    return { suffix: '', url: text };
  }

  return {
    suffix,
    url: text.slice(0, -suffix.length),
  };
};

const splitLinkedTextSegments = (text: string) => {
  const segments: Array<{ text: string; url?: true }> = [];
  let cursor = 0;

  for (const match of text.matchAll(URL_TEXT_PATTERN)) {
    const raw = match[0];
    const index = match.index ?? 0;
    const { suffix, url } = trimUrlPunctuation(raw);

    if (!url || !isUrl(url)) {
      continue;
    }

    if (index > cursor) {
      segments.push({ text: text.slice(cursor, index) });
    }

    segments.push({ text: url, url: true });

    if (suffix) {
      segments.push({ text: suffix });
    }

    cursor = index + raw.length;
  }

  if (segments.length === 0) {
    return null;
  }

  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor) });
  }

  return segments;
};

const insertLinkText = (tx: Transaction, url: string) => {
  const selection = tx.selection();

  if (!selection) return;

  const isCollapsed = rangeIsCollapsed(selection);
  const link: LinkElement = {
    type: 'link',
    url,
    children: isCollapsed ? [{ text: url }] : [],
  };

  if (isCollapsed) {
    if (
      nodesSome(tx, {
        match: (n) => isElementNode(n) && n.type === 'link',
      })
    ) {
      nodesUnwrap(tx, {
        match: (n: Descendant) => isElementNode(n) && n.type === 'link',
      });
    }
    nodesInsert(tx, link);
  } else if (nodesWrap(tx, link, { replace: true, split: true })) {
    selectionCollapse(tx, { edge: 'end' });
  } else {
    textInsert(tx, url);
    return;
  }
  selectionMove(tx, { unit: 'offset' });
};

export const inline = () =>
  definePlugin({
    key: 'inline',
    build: () => [
      override(InsertData, ({ input, next, tx }) => {
        const text = input.getData?.('text/plain') ?? '';
        const selection = selectionGet(tx);

        if (!text || !isUrl(text) || !selection) return next();

        const isCollapsed = rangeIsCollapsed(selection);
        const link: LinkElement = {
          type: 'link',
          url: text,
          children: isCollapsed ? [{ text }] : [],
        };

        if (isCollapsed) {
          if (
            nodesSome(tx, {
              match: (node) => isElementNode(node) && node.type === 'link',
            })
          ) {
            nodesUnwrap(tx, {
              match: (node: Descendant) =>
                isElementNode(node) && node.type === 'link',
            });
          }
          nodesInsert(tx, link);
          selectionMove(tx, { unit: 'offset' });
          return true;
        }

        const wrapped = nodesWrap(tx, link, { replace: true, split: true });
        return wrapped ? true : next();
      }),
      override(InsertText, ({ input, next, tx }) => {
        const selection = selectionGet(tx);
        if (!selection) return next();
        const segments = isUrl(input.text)
          ? [{ text: input.text, url: true }]
          : rangeIsCollapsed(selection)
            ? splitLinkedTextSegments(input.text)
            : null;
        if (!segments) return next();

        for (const segment of segments) {
          if (segment.url) insertLinkText(tx, segment.text);
          else textInsert(tx, segment.text);
        }
        return true;
      }),
      schemaContribution(
        {
          elements: {
            badge: {
              content: schema.content.text({ default: 'text', min: 1 }),
              inline: true,
              readOnly: true,
              selectable: false,
            },
            button: {
              content: schema.content.text({ default: 'text', min: 1 }),
              inline: true,
            },
            link: {
              content: schema.content.text({ default: 'text', min: 1 }),
              inline: true,
            },
          },
        },
        'inline'
      ),
    ],
  });

export const isLinkActive = (editor: Editor): boolean =>
  nodesSome(editor, {
    match: (n) => isElementNode(n) && n.type === 'link',
  });

export const unwrapLink = (editor: Editor) => {
  editor.update((tx) => {
    nodesUnwrap(tx, {
      match: (n: Descendant) => isElementNode(n) && n.type === 'link',
    });
  });
};

export const wrapLink = (editor: Editor, url: string) => {
  editor.update((tx) => {
    const selection = tx.selection();

    if (!selection) return;

    const isCollapsed = rangeIsCollapsed(selection);
    const link: LinkElement = {
      type: 'link',
      url,
      children: isCollapsed ? [{ text: url }] : [],
    };

    if (isCollapsed) {
      if (
        nodesSome(tx, {
          match: (node) => isElementNode(node) && node.type === 'link',
        })
      ) {
        nodesUnwrap(tx, {
          match: (node: Descendant) =>
            isElementNode(node) && node.type === 'link',
        });
      }
      nodesInsert(tx, link);
      selectionMove(tx, { unit: 'offset' });
    } else {
      nodesWrap(tx, link, { replace: true, split: true });
    }
  });

  return true;
};

export const wrapButton = (editor: Editor) => {
  editor.update((tx) => {
    if (
      nodesSome(tx, {
        match: (n) => isElementNode(n) && n.type === 'button',
      })
    ) {
      nodesUnwrap(tx, {
        match: (n: Descendant) => isElementNode(n) && n.type === 'button',
      });

      return;
    }

    const selection = tx.selection();

    if (!selection) return;

    const isCollapsed = rangeIsCollapsed(selection);
    const button: ButtonElement = {
      type: 'button',
      children: isCollapsed ? [{ text: 'Edit me!' }] : [],
    };

    if (isCollapsed) {
      nodesInsert(tx, button);
    } else {
      nodesWrap(tx, button, { split: true });
      selectionCollapse(tx, { edge: 'end' });
    }
  });
};
