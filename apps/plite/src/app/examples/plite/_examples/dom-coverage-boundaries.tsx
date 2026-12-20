import { parseAsBoolean, useQueryStates } from 'nuqs';
import {
  HtmlPlugin,
  definePlugin,
  definePluginCompartment,
  editorCommands,
  NodeApi,
  PathApi,
  RangeApi,
  schema,
  type ElementNode,
} from 'platejs';
import { history } from 'platejs/history';
import {
  registryWidgetAdapter,
  EditorContent,
  type RenderElementProps,
  EditorRoot,
  useCreateEditor,
} from 'platejs/react';
import React, { useCallback, useEffect, useMemo, useState } from 'react';

import { Button } from '@/components/ui/button';

import { replaceQueryOptions } from './query-controls';

const hiddenBodyPath = [2, 1, 0];

type HiddenBoundaryState = {
  deepHidden: boolean;
  footerHidden: boolean;
  headerHidden: boolean;
  innerHidden: boolean;
  outerHidden: boolean;
};

const hiddenBoundaryQueryParsers = {
  deepHidden: parseAsBoolean.withDefault(true),
  footerHidden: parseAsBoolean.withDefault(true),
  headerHidden: parseAsBoolean.withDefault(true),
  innerHidden: parseAsBoolean.withDefault(true),
  outerHidden: parseAsBoolean.withDefault(true),
};

const hiddenBoundaryUrlKeys = {
  deepHidden: 'deep_hidden',
  footerHidden: 'footer_hidden',
  headerHidden: 'header_hidden',
  innerHidden: 'inner_hidden',
  outerHidden: 'outer_hidden',
};

const sectionBodyHidden: Partial<Record<string, keyof HiddenBoundaryState>> = {
  'deep-section': 'deepHidden',
  'nested-section': 'innerHidden',
  section: 'outerHidden',
};

const isolateHiddenContent = definePlugin('domCoverageIsolating', {
  schema: {
    elements: {
      'deep-section': { content: schema.content.openBlocks(), isolating: true },
      footer: schema.element.textBlock({ isolating: true }),
      header: schema.element.textBlock({ isolating: true }),
      'nested-section': {
        content: schema.content.openBlocks(),
        isolating: true,
      },
      section: { content: schema.content.openBlocks(), isolating: true },
    },
  },
});

const hiddenSectionEnterSlot = definePluginCompartment(
  'domCoverageHiddenEnter'
);

const exitHiddenSectionOnEnter = (hidden: HiddenBoundaryState) =>
  definePlugin('domCoverageHiddenEnter', {
    commands: ({ handle }) => [
      handle(editorCommands.insertBreak, ({ state }) => {
        const selection = state.selection();

        if (!selection || !RangeApi.isCollapsed(selection)) return false;

        const summary = state.nodes.above({
          match: (node) => NodeApi.isElement(node) && node.type === 'summary',
        });
        const section = summary && state.nodes.parent(summary[1]);
        const hiddenKey =
          section && NodeApi.isElement(section[0])
            ? sectionBodyHidden[section[0].type]
            : undefined;

        if (!section || !hiddenKey || !hidden[hiddenKey]) return false;

        return state.transaction((tx) => {
          const nextPath = PathApi.next(section[1]);
          const point = tx.nodes.get(nextPath)
            ? tx.points.start(nextPath)
            : undefined;

          if (point) {
            tx.selection.set(point);

            return;
          }

          tx.nodes.insert(
            { children: [{ text: '' }], type: 'paragraph' },
            { at: nextPath, select: true }
          );
        });
      }),
    ],
  });

const DomCoverageBoundariesExample = () => {
  const [
    { deepHidden, footerHidden, headerHidden, innerHidden, outerHidden },
    setHiddenBoundaryControls,
  ] = useQueryStates(hiddenBoundaryQueryParsers, {
    ...replaceQueryOptions,
    urlKeys: hiddenBoundaryUrlKeys,
  });
  const [copyPreview, setCopyPreview] = useState('');
  const [traceTick, setTraceTick] = useState(0);
  const hiddenBoundaries = useMemo(
    () => ({
      deepHidden,
      footerHidden,
      headerHidden,
      innerHidden,
      outerHidden,
    }),
    [deepHidden, footerHidden, headerHidden, innerHidden, outerHidden]
  );
  const editor = useCreateEditor({
    plugins: [
      HtmlPlugin,
      history(),
      isolateHiddenContent,
      hiddenSectionEnterSlot.of(exitHiddenSectionOnEnter(hiddenBoundaries)),
    ],
    initialValue: [
      {
        type: 'header',
        children: [{ text: 'Hidden header text' }],
      },
      {
        type: 'paragraph',
        children: [
          { text: 'Visible introduction before the collapsed section.' },
        ],
      },
      {
        type: 'section',
        children: [
          {
            type: 'summary',
            children: [{ text: 'Section summary stays mounted.' }],
          },
          {
            type: 'paragraph',
            children: [{ text: 'Hidden alpha' }],
          },
          {
            type: 'nested-section',
            children: [
              {
                type: 'summary',
                children: [{ text: 'Nested summary stays mounted.' }],
              },
              {
                type: 'paragraph',
                children: [{ text: 'Nested hidden body' }],
              },
              {
                type: 'deep-section',
                children: [
                  {
                    type: 'summary',
                    children: [{ text: 'Deep summary stays mounted.' }],
                  },
                  {
                    type: 'paragraph',
                    children: [{ text: 'Deep hidden body' }],
                  },
                ],
              },
            ],
          },
          {
            type: 'bulleted-list',
            children: [
              {
                type: 'list-item',
                children: [{ text: 'Hidden list item' }],
              },
            ],
          },
        ],
      },
      {
        type: 'paragraph',
        children: [{ text: 'Visible paragraph after the collapsed section.' }],
      },
      {
        type: 'footer',
        children: [{ text: 'Hidden footer text' }],
      },
    ] as ElementNode[],
  });

  useEffect(() => {
    editor.update.plugins.reconfigure(
      hiddenSectionEnterSlot,
      exitHiddenSectionOnEnter(hiddenBoundaries)
    );
  }, [editor, hiddenBoundaries]);

  const toggleHiddenBoundary = useCallback(
    (key: keyof HiddenBoundaryState) => {
      void setHiddenBoundaryControls({ [key]: !hiddenBoundaries[key] });
    },
    [hiddenBoundaries, setHiddenBoundaryControls]
  );

  const refreshTrace = useCallback(() => {
    setTimeout(() => {
      setTraceTick((tick) => tick + 1);
    }, 0);
  }, []);

  const updateHiddenBody = useCallback(() => {
    editor.update((tx) => {
      const node = tx.nodes.get(hiddenBodyPath)?.[0];

      if (!node) return;

      const text =
        typeof (node as { text?: unknown }).text === 'string'
          ? (node as { text: string }).text
          : '';

      tx.text.insert(` update-${Date.now().toString().slice(-4)}`, {
        at: { offset: text.length, path: [...hiddenBodyPath] },
      });
    });
    refreshTrace();
  }, [editor, refreshTrace]);

  const selectHiddenBody = useCallback(() => {
    editor.update((tx) => {
      const node = tx.nodes.get(hiddenBodyPath)?.[0];

      if (!node) return;

      const text =
        typeof (node as { text?: unknown }).text === 'string'
          ? (node as { text: string }).text
          : '';

      tx.selection.set({
        anchor: { offset: 0, path: [...hiddenBodyPath] },
        focus: { offset: text.length, path: [...hiddenBodyPath] },
      });
    });
    refreshTrace();
  }, [editor, refreshTrace]);

  const selectAll = useCallback(() => {
    editor.update.selection.set({
      anchor: { offset: 0, path: [0, 0] },
      focus: {
        offset: NodeApi.string(editor.read.children()[4]).length,
        path: [4, 0],
      },
    });
    refreshTrace();
  }, [editor, refreshTrace]);

  const copySelection = useCallback(() => {
    const data = new DataTransfer();

    editor.api.dom.clipboard.writeSelection(data);
    setCopyPreview(
      [
        `text/plain: ${data.getData('text/plain')}`,
        `text/html: ${data.getData('text/html')}`,
        `fragment: ${
          data.getData('application/x-editor-fragment') ? 'present' : 'missing'
        }`,
      ].join('\n\n')
    );
  }, [editor]);
  const renderElement = useCallback(
    (props: RenderElementProps) => (
      <Element {...props} hiddenBoundaries={hiddenBoundaries} />
    ),
    [hiddenBoundaries]
  );

  return (
    <div className="editor-dom-coverage-page">
      <div className="editor-dom-coverage-toolbar">
        <Button
          onClick={() => {
            toggleHiddenBoundary('headerHidden');
          }}
          type="button"
          variant="outline"
        >
          Header
        </Button>
        <Button
          onClick={() => {
            toggleHiddenBoundary('outerHidden');
          }}
          type="button"
          variant="outline"
        >
          Outer
        </Button>
        <Button
          onClick={() => {
            toggleHiddenBoundary('innerHidden');
          }}
          type="button"
          variant="outline"
        >
          Nested
        </Button>
        <Button
          onClick={() => {
            toggleHiddenBoundary('deepHidden');
          }}
          type="button"
          variant="outline"
        >
          Deep
        </Button>
        <Button
          onClick={() => {
            toggleHiddenBoundary('footerHidden');
          }}
          type="button"
          variant="outline"
        >
          Footer
        </Button>
        <Button onClick={updateHiddenBody} type="button" variant="outline">
          Update hidden body
        </Button>
        <Button onClick={selectHiddenBody} type="button" variant="outline">
          Select hidden body
        </Button>
        <Button onClick={selectAll} type="button" variant="outline">
          Select all
        </Button>
        <Button onClick={copySelection} type="button" variant="outline">
          Copy
        </Button>
      </div>

      <div className="editor-dom-coverage-editor-wrap">
        <EditorRoot editor={editor}>
          <EditorContent
            autoFocus
            className="editor-dom-coverage-editor"
            placeholder="Try toggles, selection, and copy"
            stages={[registryWidgetAdapter({ renderElement })]}
            spellCheck
          />
        </EditorRoot>
      </div>

      <pre className="editor-dom-coverage-debug">
        {JSON.stringify({ hiddenBoundaries }, null, 2)}
        {traceTick ? `\ntraceTick: ${traceTick}` : ''}
      </pre>

      <pre className="editor-dom-coverage-copy">
        {copyPreview || 'copy payload appears here'}
      </pre>
    </div>
  );
};

const Element = ({
  attributes,
  children,
  element,
  hiddenBoundaries,
  slots,
}: RenderElementProps & { hiddenBoundaries: HiddenBoundaryState }) => {
  const { deepHidden, footerHidden, headerHidden, innerHidden, outerHidden } =
    hiddenBoundaries;
  const childNodes = React.Children.toArray(children);

  switch (element.type) {
    case 'header': {
      return (
        <slots.contentBoundary
          boundaryId="hidden-header"
          mounted={!headerHidden}
          renderPlaceholder={() => (
            <CoveragePlaceholder label="Hidden header placeholder">
              Header hidden
            </CoveragePlaceholder>
          )}
          scope={{ type: 'self' }}
        />
      );
    }
    case 'section': {
      return (
        <div {...attributes} style={{ position: 'relative' }}>
          <div className="editor-dom-coverage-summary" contentEditable={false}>
            Outer section
          </div>
          {childNodes[0]}
          <slots.contentBoundary
            boundaryId="outer-section-body"
            mounted={!outerHidden}
            renderPlaceholder={() => (
              <CoveragePlaceholder label="Collapsed outer section body">
                Outer body collapsed
              </CoveragePlaceholder>
            )}
            scope={{ from: 1, to: childNodes.length - 1, type: 'children' }}
          />
        </div>
      );
    }
    case 'nested-section': {
      return (
        <div {...attributes} style={{ position: 'relative' }}>
          <div className="editor-dom-coverage-summary" contentEditable={false}>
            Nested section
          </div>
          {childNodes[0]}
          <slots.contentBoundary
            boundaryId="nested-section-body"
            mounted={!innerHidden}
            renderPlaceholder={() => (
              <CoveragePlaceholder label="Collapsed nested section body">
                Nested body collapsed
              </CoveragePlaceholder>
            )}
            scope={{ from: 1, to: childNodes.length - 1, type: 'children' }}
          />
        </div>
      );
    }
    case 'deep-section': {
      return (
        <div {...attributes} style={{ position: 'relative' }}>
          <div className="editor-dom-coverage-summary" contentEditable={false}>
            Deep section
          </div>
          {childNodes[0]}
          <slots.contentBoundary
            boundaryId="deep-section-body"
            mounted={!deepHidden}
            renderPlaceholder={() => (
              <CoveragePlaceholder label="Collapsed deep section body">
                Deep body collapsed
              </CoveragePlaceholder>
            )}
            scope={{ from: 1, to: childNodes.length - 1, type: 'children' }}
          />
        </div>
      );
    }
    case 'bulleted-list': {
      return <ul>{children}</ul>;
    }
    case 'list-item': {
      return <li>{children}</li>;
    }
    case 'footer': {
      return (
        <slots.contentBoundary
          boundaryId="hidden-footer"
          mounted={!footerHidden}
          renderPlaceholder={() => (
            <CoveragePlaceholder label="Hidden footer placeholder">
              Footer hidden
            </CoveragePlaceholder>
          )}
          scope={{ type: 'self' }}
        />
      );
    }
    default: {
      return (
        <div {...attributes} style={{ position: 'relative' }}>
          {children}
        </div>
      );
    }
  }
};

const CoveragePlaceholder = ({
  children,
  label,
}: {
  children: React.ReactNode;
  label: string;
}) => (
  <span
    aria-label={label}
    className="editor-dom-coverage-placeholder"
    role="note"
  >
    {children}
  </span>
);

export default DomCoverageBoundariesExample;
