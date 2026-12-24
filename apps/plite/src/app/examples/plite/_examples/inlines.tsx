import isUrl from 'is-url';
import {
  HtmlPlugin,
  definePlugin,
  type Descendant,
  editorCommands,
  type Transaction,
  schema,
  isElementNode,
  rangeIsCollapsed,
  MoveSelection,
  nodesInsert,
  nodesSome,
  nodesUnwrap,
  nodesWrap,
  selectionCollapse,
  selectionGet,
  selectionMove,
  textInsert,
} from 'platejs';
import { PointerPlugin } from 'platejs/dnd';
import { domCommands, isHotkey } from 'platejs/dom';
import { history } from 'platejs/history';
import * as PliteReact from 'platejs/react';
import {
  registryWidgetAdapter,
  EditorContent,
  type Editor,
  type RenderElementProps,
  useCreateEditor,
  useEditor,
  useEditorSelector,
  useElementSelected,
} from 'platejs/react';
import type React from 'react';
import { type PointerEvent, useMemo } from 'react';

import { cn } from '@/utils/cn';

import { Button, Icon, Toolbar } from './components';
import type {
  BadgeElement,
  ButtonElement,
  LinkElement,
} from './custom-types.d';
import { paragraphDOM } from './rich-text-dom';

const InlinesExample = () => {
  const editor = useCreateEditor({
    plugins: [HtmlPlugin, history(), PointerPlugin, inline()],
    initialValue: [
      {
        type: 'paragraph',
        children: [
          {
            text: 'In addition to block nodes, you can create inline nodes. Here is a ',
          },
          {
            type: 'link',
            url: 'https://en.wikipedia.org/wiki/Hypertext',
            children: [{ text: 'hyperlink' }],
          },
          {
            text: ', and here is a more unusual inline: an ',
          },
          {
            type: 'button',
            children: [{ text: 'editable button' }],
          },
          {
            text: '! Here is a read-only inline: ',
          },
          {
            type: 'badge',
            children: [{ text: 'Approved' }],
          },
          {
            text: '.',
          },
        ],
      },
      {
        type: 'paragraph',
        children: [
          {
            text: 'There are two ways to add links. You can either add a link via the toolbar icon above, or if you want in on a little secret, copy a URL to your clipboard and paste it while a range of text is selected. ',
          },
          // The following is an example of an inline at the end of a block.
          // This is an edge case that can cause issues.
          {
            type: 'link',
            url: 'https://twitter.com/JustMissEmma/status/1448679899531726852',
            children: [{ text: 'Finally, here is our favorite dog video.' }],
          },
          { text: '' },
        ],
      },
    ],
  });
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const selection = selectionGet(editor);

    // Default left/right behavior is unit:'character'.
    // This fails to distinguish between two cursor positions, such as
    // <inline>foo<cursor/></inline> vs <inline>foo</inline><cursor/>.
    // Here we modify the behavior to unit:'offset'.
    // This lets the user step into and out of the inline without stepping over characters.
    // You may wish to customize this further to only use unit:'offset' in specific cases.
    if (selection && rangeIsCollapsed(selection)) {
      if (isHotkey('left', event)) {
        editor.update((tx) => {
          tx.run(MoveSelection, { unit: 'offset', reverse: true });
        });
        return true;
      }
      if (isHotkey('right', event)) {
        editor.update((tx) => {
          tx.run(MoveSelection, { unit: 'offset' });
        });
        return true;
      }
    }

    return undefined;
  };

  return (
    <PliteReact.EditorRoot editor={editor}>
      <Toolbar>
        <AddLinkButton />
        <RemoveLinkButton />
        <ToggleEditableButtonButton />
      </Toolbar>
      <EditorContent
        onKeyDown={onKeyDown}
        placeholder="Enter some text..."
        domSpec={{
          ...paragraphDOM,
          // Keeps end-of-block clicks outside the trailing inline in Chromium.
          leaf: (_, text) => ({
            className:
              text.text === '' ? 'editor-inlines-empty-text' : undefined,
          }),
        }}
        stages={[
          registryWidgetAdapter({
            components: {
              badge: BadgeComponent,
              button: EditableButtonComponent,
              link: LinkComponent,
            },
          }),
        ]}
      />
    </PliteReact.EditorRoot>
  );
};

const inline = () =>
  definePlugin('inline', {
    commands: ({ around, handle }) => [
      around(domCommands.insertData, ({ input, next, state }) => {
        const text = input.getData('text/plain');
        const selection = selectionGet(state);

        if (!text || !isUrl(text) || !selection) return next();

        let wrapped = true;
        const transaction = state.transaction((tx) => {
          const currentSelection = tx.selection();

          if (!currentSelection) return;

          const isCollapsed = rangeIsCollapsed(currentSelection);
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
          } else {
            wrapped = nodesWrap(tx, link, { replace: true, split: true });
          }
        });

        return wrapped ? transaction : next();
      }),
      handle(editorCommands.insertText, ({ input, state }) => {
        const selection = selectionGet(state);
        if (!selection) return false;
        const segments = isUrl(input.text)
          ? [{ text: input.text, url: true }]
          : rangeIsCollapsed(selection)
            ? splitLinkedTextSegments(input.text)
            : null;
        if (!segments) return false;

        return state.transaction((tx) => {
          for (const segment of segments) {
            if (segment.url) insertLinkText(tx, segment.text);
            else textInsert(tx, segment.text);
          }
        });
      }),
    ],
    schema: {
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
  });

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

const isLinkActive = (editor: Editor): boolean =>
  nodesSome(editor, {
    match: (n) => isElementNode(n) && n.type === 'link',
  });

const unwrapLink = (editor: Editor) => {
  editor.update((tx) => {
    nodesUnwrap(tx, {
      match: (n: Descendant) => isElementNode(n) && n.type === 'link',
    });
  });
};

const wrapLink = (editor: Editor, url: string) => {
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

const wrapButton = (editor: Editor) => {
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

// Put this at the start and end of an inline component to work around this Chromium bug:
// https://bugs.chromium.org/p/chromium/issues/detail?id=1249405
const InlineChromiumBugfix = () => (
  <span className="editor-inlines-chromium-bugfix" contentEditable={false}>
    {/* Non-breaking space */}
    {String.fromCodePoint(160)}
  </span>
);

const allowedSchemes = new Set(['http:', 'https:', 'mailto:', 'tel:']);

const LinkComponent = ({
  attributes,
  children,
  element,
}: RenderElementProps<LinkElement>) => {
  const selected = useElementSelected();
  const safeUrl = useMemo(() => {
    let parsedUrl: URL | null = null;
    try {
      parsedUrl = new URL(element.url);
    } catch {
      // Invalid links remain untrusted and are discarded below.
    }
    if (parsedUrl && allowedSchemes.has(parsedUrl.protocol)) {
      return parsedUrl.href;
    }
    return 'about:blank';
  }, [element.url]);

  return (
    <a
      {...attributes}
      className={cn(
        'editor-inlines-link',
        selected && 'editor-inlines-link-selected'
      )}
      href={safeUrl}
    >
      <InlineChromiumBugfix />
      {children}
      <InlineChromiumBugfix />
    </a>
  );
};

const EditableButtonComponent = ({
  attributes,
  children,
}: RenderElementProps<ButtonElement>) => (
  /*
      This is a span with button-like CSS rather than a native button.
      Chrome and Safari handle display:inline-block poorly inside
      contenteditable, and CSS cannot override the native button display:
      - https://bugs.webkit.org/show_bug.cgi?id=105898
      - https://bugs.chromium.org/p/chromium/issues/detail?id=1088403
      - https://github.com/w3c/csswg-drafts/issues/3226
    */
  <span
    {...attributes}
    // Margin is necessary to clearly show the cursor adjacent to the button
    className="editor-inlines-editable-button"
  >
    <InlineChromiumBugfix />
    {children}
    <InlineChromiumBugfix />
  </span>
);

const BadgeComponent = ({
  attributes,
  children,
}: RenderElementProps<BadgeElement>) => {
  const selected = useElementSelected();

  return (
    <span
      {...attributes}
      className={cn('editor-inlines-badge', selected && 'is-selected')}
      contentEditable={false}
      data-playwright-selected={selected}
    >
      <InlineChromiumBugfix />
      {children}
      <InlineChromiumBugfix />
    </span>
  );
};

const AddLinkButton = () => {
  const editor = useEditor();
  const active = useEditorSelector((innerEditor) => isLinkActive(innerEditor));
  return (
    <Button
      active={active}
      onClick={() => {
        const url = window.prompt.bind(window)('Enter the URL of the link:');
        if (!url) return;

        wrapLink(editor, url);
      }}
      onPointerDown={(event: PointerEvent<HTMLButtonElement>) => {
        event.preventDefault();
      }}
    >
      <Icon>link</Icon>
    </Button>
  );
};

const RemoveLinkButton = () => {
  const editor = useEditor();
  const active = useEditorSelector((innerEditor2) =>
    isLinkActive(innerEditor2)
  );

  return (
    <Button
      active={active}
      onClick={() => {
        unwrapLink(editor);
      }}
      onPointerDown={(event: PointerEvent<HTMLButtonElement>) => {
        event.preventDefault();
      }}
    >
      <Icon>link_off</Icon>
    </Button>
  );
};

const ToggleEditableButtonButton = () => {
  const editor = useEditor();
  return (
    <Button
      active
      onClick={() => {
        wrapButton(editor);
      }}
      onPointerDown={(event: PointerEvent<HTMLButtonElement>) => {
        event.preventDefault();
      }}
    >
      <Icon>smart_button</Icon>
    </Button>
  );
};

export default InlinesExample;
