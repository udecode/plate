import {
  type RenderElementProps,
  useEditor,
  useEditorSelector,
  useElementSelected,
} from 'platejs/react';
import { type PointerEvent, useMemo } from 'react';

import { cn } from '@/utils/cn';

import { Button, Icon } from '../components';
import type {
  BadgeElement,
  ButtonElement,
  LinkElement,
} from '../custom-types.d';
import { isLinkActive, unwrapLink, wrapButton, wrapLink } from './plugin';

// Put this at the start and end of an inline component to work around this Chromium bug:
// https://bugs.chromium.org/p/chromium/issues/detail?id=1249405
const InlineChromiumBugfix = () => (
  <span className="editor-inlines-chromium-bugfix" contentEditable={false}>
    {/* Non-breaking space */}
    {String.fromCodePoint(160)}
  </span>
);

const allowedSchemes = new Set(['http:', 'https:', 'mailto:', 'tel:']);

export const LinkComponent = ({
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

export const EditableButtonComponent = ({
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

export const BadgeComponent = ({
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

export const AddLinkButton = () => {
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

export const RemoveLinkButton = () => {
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

export const ToggleEditableButtonButton = () => {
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
