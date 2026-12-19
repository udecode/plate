import isUrl from 'is-url';
import {
  definePlugin,
  type Descendant,
  editorCommands,
  type EditorTransactionSpecBuilder,
  NodeApi,
  RangeApi,
  schema,
} from 'platejs';
import { domCommands, isHotkey } from 'platejs/dom';
import { history } from 'platejs/history';
import * as PliteReact from 'platejs/react';
import {
  EditorContent,
  type Editor,
  type RenderElementProps,
  type RenderTextProps,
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
  CustomElement,
  LinkElement,
  ParagraphElement,
} from './custom-types.d';

const InlinesExample = () => {
  const editor = useCreateEditor({
    plugins: [history(), inline()],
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
    const selection = editor.read.selection();

    // Default left/right behavior is unit:'character'.
    // This fails to distinguish between two cursor positions, such as
    // <inline>foo<cursor/></inline> vs <inline>foo</inline><cursor/>.
    // Here we modify the behavior to unit:'offset'.
    // This lets the user step into and out of the inline without stepping over characters.
    // You may wish to customize this further to only use unit:'offset' in specific cases.
    if (selection && RangeApi.isCollapsed(selection)) {
      if (isHotkey('left', event)) {
        editor.update.selection.move({ unit: 'offset', reverse: true });
        return true;
      }
      if (isHotkey('right', event)) {
        editor.update.selection.move({ unit: 'offset' });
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
        renderElement={renderElement}
        renderText={InlineText}
      />
    </PliteReact.EditorRoot>
  );
};

const inline = () =>
  definePlugin('inline', {
    commands: ({ around, handle }) => [
      around(domCommands.insertData, ({ input, next, state }) => {
        const text = input.getData('text/plain');
        const selection = state.selection();

        if (!text || !isUrl(text) || !selection) return next();

        let wrapped = true;
        const transaction = state.transaction((tx) => {
          const currentSelection = tx.selection();

          if (!currentSelection) return;

          const isCollapsed = RangeApi.isCollapsed(currentSelection);
          const link: LinkElement = {
            type: 'link',
            url: text,
            children: isCollapsed ? [{ text }] : [],
          };

          if (isCollapsed) {
            if (
              tx.nodes.some({
                match: (node) =>
                  NodeApi.isElement(node) && node.type === 'link',
              })
            ) {
              tx.nodes.unwrap({
                match: (node: Descendant) =>
                  NodeApi.isElement(node) && node.type === 'link',
              });
            }
            tx.nodes.insert(link);
            tx.selection.move({ unit: 'offset' });
          } else {
            wrapped = tx.nodes.wrap(link, { replace: true, split: true });
          }
        });

        return wrapped ? transaction : next();
      }),
      handle(editorCommands.insertText, ({ input, state }) => {
        let handled = false;
        const transaction = state.transaction((tx) => {
          handled = isUrl(input.text)
            ? insertLinkText(tx, input.text)
            : insertLinkedTextSegments(tx, input.text);
        });

        return handled ? transaction : false;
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

const insertLinkText = (tx: EditorTransactionSpecBuilder, url: string) => {
  const selection = tx.selection();

  if (!selection) return false;

  const isCollapsed = RangeApi.isCollapsed(selection);
  const link: LinkElement = {
    type: 'link',
    url,
    children: isCollapsed ? [{ text: url }] : [],
  };

  if (isCollapsed) {
    if (
      tx.nodes.some({
        match: (n) => NodeApi.isElement(n) && n.type === 'link',
      })
    ) {
      tx.nodes.unwrap({
        match: (n: Descendant) => NodeApi.isElement(n) && n.type === 'link',
      });
    }
    tx.nodes.insert(link);
  } else if (tx.nodes.wrap(link, { replace: true, split: true })) {
    tx.selection.collapse({ edge: 'end' });
  } else {
    return false;
  }
  tx.selection.move({ unit: 'offset' });

  return true;
};

const insertLinkedTextSegments = (
  tx: EditorTransactionSpecBuilder,
  text: string
) => {
  const selection = tx.selection();

  if (!selection || !RangeApi.isCollapsed(selection)) {
    return false;
  }

  const segments = splitLinkedTextSegments(text);

  if (!segments) {
    return false;
  }

  for (const segment of segments) {
    if (segment.url) {
      insertLinkText(tx, segment.text);
    } else {
      tx.text.insert(segment.text);
    }
  }

  return true;
};

const renderElement = (props: RenderElementProps<CustomElement>) => {
  switch (props.element.type) {
    case 'badge': {
      return (
        <BadgeComponent {...(props as RenderElementProps<BadgeElement>)} />
      );
    }
    case 'button': {
      return (
        <EditableButtonComponent
          {...(props as RenderElementProps<ButtonElement>)}
        />
      );
    }
    case 'link': {
      return <LinkComponent {...(props as RenderElementProps<LinkElement>)} />;
    }
    case 'paragraph': {
      return (
        <ParagraphComponent
          {...(props as RenderElementProps<ParagraphElement>)}
        />
      );
    }
    default: {
      return null;
    }
  }
};

const isLinkActive = (editor: Editor): boolean =>
  editor.read.nodes.some({
    match: (n) => NodeApi.isElement(n) && n.type === 'link',
  });

const unwrapLink = (editor: Editor) => {
  editor.update.nodes.unwrap({
    match: (n: Descendant) => NodeApi.isElement(n) && n.type === 'link',
  });
};

const wrapLink = (editor: Editor, url: string) => {
  editor.update((tx) => {
    const selection = tx.selection();

    if (!selection) return;

    const isCollapsed = RangeApi.isCollapsed(selection);
    const link: LinkElement = {
      type: 'link',
      url,
      children: isCollapsed ? [{ text: url }] : [],
    };

    if (isCollapsed) {
      if (
        tx.nodes.some({
          match: (node) => NodeApi.isElement(node) && node.type === 'link',
        })
      ) {
        tx.nodes.unwrap({
          match: (node: Descendant) =>
            NodeApi.isElement(node) && node.type === 'link',
        });
      }
      tx.nodes.insert(link);
      tx.selection.move({ unit: 'offset' });
    } else {
      tx.nodes.wrap(link, { replace: true, split: true });
    }
  });

  return true;
};

const wrapButton = (editor: Editor) => {
  editor.update((tx) => {
    if (
      tx.nodes.some({
        match: (n) => NodeApi.isElement(n) && n.type === 'button',
      })
    ) {
      tx.nodes.unwrap({
        match: (n: Descendant) => NodeApi.isElement(n) && n.type === 'button',
      });

      return;
    }

    const selection = tx.selection();

    if (!selection) return;

    const isCollapsed = RangeApi.isCollapsed(selection);
    const button: ButtonElement = {
      type: 'button',
      children: isCollapsed ? [{ text: 'Edit me!' }] : [],
    };

    if (isCollapsed) {
      tx.nodes.insert(button);
    } else {
      tx.nodes.wrap(button, { split: true });
      tx.selection.collapse({ edge: 'end' });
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

const ParagraphComponent = ({
  attributes,
  children,
}: RenderElementProps<ParagraphElement>) => <p {...attributes}>{children}</p>;

const InlineText = (props: RenderTextProps) => {
  const { attributes, children, text } = props;
  return (
    <span
      // Keeps end-of-block clicks outside the trailing inline in Chromium.
      // https://github.com/ianstormtaylor/slate/issues/4704#issuecomment-1006696364
      className={cn(text.text === '' && 'editor-inlines-empty-text')}
      {...attributes}
    >
      {children}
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
