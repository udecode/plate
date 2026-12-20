import { type ElementNode, HtmlPlugin } from 'platejs';
import { history } from 'platejs/history';
import {
  registryWidgetAdapter,
  EditorContent,
  EditorRoot,
  useCreateEditor,
  useEditorFocused,
  useElementSelected,
  type RenderElementProps,
  type RenderVoidProps,
} from 'platejs/react';
import type React from 'react';
import { useMemo } from 'react';

import { cn } from '@/utils/cn';

import type {
  CustomElement,
  ImageElement as ImageElementType,
} from './custom-types.d';
import { html } from './paste-html-import';
import { RichTextBlock } from './rich-text-dom';

const PasteHtmlExample = () => {
  const editor = useCreateEditor({
    plugins: [history(), html(), HtmlPlugin],
    initialValue: [
      {
        type: 'paragraph',
        children: [
          {
            text: "By default, pasting content into a Plite editor will use the clipboard's ",
          },
          { text: "'text/plain'", code: true },
          {
            text: " data. That's okay for some use cases, but sometimes you want users to be able to paste in content and have it maintain its formatting. To do this, your editor needs to handle ",
          },
          { text: "'text/html'", code: true },
          { text: ' data. ' },
        ],
      },
      {
        type: 'paragraph',
        children: [{ text: 'This is an example of doing exactly that!' }],
      },
      {
        type: 'paragraph',
        children: [
          {
            text: 'Try it out for yourself! Copy and paste some rendered HTML rich text content (not the source code) from another site into this editor and its formatting should be preserved.',
          },
        ],
      },
    ],
  });

  return (
    <EditorRoot editor={editor}>
      <EditorContent
        placeholder="Paste in some HTML..."
        stages={[
          registryWidgetAdapter({
            renderElement: Element,
            renderVoid: ({ element, slots }) => {
              switch (element.type) {
                case 'image': {
                  return <ImageElement element={element} slots={slots} />;
                }
                default: {
                  return null;
                }
              }
            },
          }),
        ]}
        domSpec={{
          leaf: (marks) => {
            const tags: string[] = [];
            if (marks.strikethrough) tags.push('del');
            if (marks.script === 'sup' || marks.script === 'sub') {
              tags.push(marks.script);
            }
            return {
              tags,
              ...(typeof marks.fontSize === 'string'
                ? { style: { fontSize: marks.fontSize } }
                : {}),
            };
          },
        }}
      />
    </EditorRoot>
  );
};

const Element = (props: RenderElementProps<CustomElement>) => {
  const { attributes, children, element } = props;
  switch (element.type) {
    case 'code-block': {
      return (
        <pre>
          <code {...attributes}>{children}</code>
        </pre>
      );
    }
    case 'table': {
      return (
        <table>
          <tbody {...attributes}>{children}</tbody>
        </table>
      );
    }
    case 'table-cell': {
      return <td {...attributes}>{children}</td>;
    }
    case 'table-row': {
      return <tr {...attributes}>{children}</tr>;
    }
    case 'link': {
      return (
        <SafeLink attributes={attributes} href={element.url}>
          {children}
        </SafeLink>
      );
    }
    default: {
      return <RichTextBlock {...props} />;
    }
  }
};

Element.domSpec = ({ element }: { element: ElementNode }) => {
  switch (element.type) {
    case 'code-block':
    case 'image':
    case 'link':
    case 'table':
    case 'table-cell':
    case 'table-row': {
      return null;
    }
    default: {
      return RichTextBlock.domSpec({ element });
    }
  }
};

const allowedSchemes = new Set(['http:', 'https:', 'mailto:', 'tel:']);

const SafeLink = ({
  children,
  href,
  attributes,
}: {
  attributes: Record<string, unknown>;
  children: React.ReactNode;
  href: string;
}) => {
  const safeHref = useMemo(() => {
    let parsedUrl: URL | null = null;
    try {
      parsedUrl = new URL(href);
    } catch {
      // Invalid links remain untrusted and are discarded below.
    }
    if (parsedUrl && allowedSchemes.has(parsedUrl.protocol)) {
      return parsedUrl.href;
    }
    return 'about:blank';
  }, [href]);

  return (
    <a href={safeHref} {...attributes}>
      {children}
    </a>
  );
};

const ImageElement = ({ element }: RenderVoidProps<ImageElementType>) => {
  const focused = useEditorFocused();
  const selected = useElementSelected();

  return (
    // oxlint-disable-next-line nextjs/no-img-element -- [P1 local-invariant] This example renders the raw pasted image URL as editor content, which is the behavior under demonstration.
    <img
      alt=""
      className={cn(
        'editor-paste-html-image',
        selected && focused && 'is-selected'
      )}
      src={element.url}
    />
  );
};

export default PasteHtmlExample;
