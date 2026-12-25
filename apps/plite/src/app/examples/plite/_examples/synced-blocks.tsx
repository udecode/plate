import {
  definePlugin,
  property,
  schema,
  nodesInsert,
  nodesSet,
  rootsCreate,
  rootsFork,
  InsertNodes,
  schemaContribution,
} from 'platejs';
import { target } from 'platejs/core';
import { history } from 'platejs/history';
import { HtmlPlugin } from 'platejs/html';
import {
  nodeViews,
  PlateView,
  type EditorElementProps,
  EditorRoot,
  useEditor,
  usePath,
  useCreateEditor,
  useRootEditor,
} from 'platejs/react';
import { createContext, type PointerEvent, useContext, useState } from 'react';

import { Button, Icon, Toolbar } from './components';
import type {
  CustomValue,
  ParagraphElement as ParagraphElementType,
  SyncedBlockElement,
} from './custom-types.d';
import { richTextBlock } from './rich-text-dom';

const CopyIdContext = createContext<() => string>(() => 'synced-copy:0');

const paragraph = (text: string): ParagraphElementType => ({
  type: 'paragraph',
  children: [{ text }],
});

const createCopyIdGenerator = () => {
  let count = 0;

  return () => {
    count += 1;

    return `synced-copy:${count}`;
  };
};

const nextSyncedBlockRoot = () => `synced-block:${crypto.randomUUID()}:body`;

const createSyncedBlock = (
  bodyRoot: string,
  copyId: string
): SyncedBlockElement => ({
  type: 'synced-block',
  childRoots: { body: bodyRoot },
  copyId,
  children: [{ text: '' }],
});

const createSyncedBlockBody = (
  first = 'Shared mission statement',
  second = 'Editing any copy updates every synced copy.'
): CustomValue => [paragraph(first), paragraph(second)];

const getNextSiblingPath = (path: readonly number[]) => [
  ...path.slice(0, -1),
  (path.at(-1) ?? 0) + 1,
];

const SyncedBlocksExample = () => {
  const sharedBodyRoot = 'synced-block:shared:body';
  const separateBodyRoot = 'synced-block:separate:body';
  const [nextCopyId] = useState(createCopyIdGenerator);
  const editor = useCreateEditor({
    plugins: [HtmlPlugin, history(), syncedBlocks(nextCopyId)],
    initialValue: {
      children: [
        paragraph('p1'),
        createSyncedBlock(sharedBodyRoot, 'original'),
        paragraph('Between synced copies.'),
        createSyncedBlock(separateBodyRoot, 'separate'),
        paragraph('Between synced documents.'),
        createSyncedBlock(sharedBodyRoot, 'copy'),
        paragraph('p2'),
      ],
      roots: {
        [sharedBodyRoot]: createSyncedBlockBody(),
        [separateBodyRoot]: createSyncedBlockBody(
          'Separate synced document',
          'This block proves a different synced root stays isolated.'
        ),
      },
    },
  });

  return (
    <CopyIdContext.Provider value={nextCopyId}>
      <EditorRoot editor={editor}>
        <Toolbar>
          <InsertSyncedBlockButton />
        </Toolbar>

        <PlateView
          aria-label="Synced blocks editor"
          placeholder="Write around synced blocks..."
          domSpec={SYNCED_BLOCKS_DOM_SPEC}
          features={SYNCED_BLOCKS_STAGES}
        />
      </EditorRoot>
    </CopyIdContext.Provider>
  );
};

const syncedBlocks = (nextCopyId: () => string) =>
  definePlugin({
    key: 'syncedBlocks',
    build() {
      return [
        schemaContribution(
          {
            elements: {
              'synced-block': {
                content: schema.content.text({ default: 'text', min: 1 }),
                contentRoots: {
                  body: {
                    content: schema.content.not(schema.content.text(), {
                      default: { type: 'paragraph' },
                      min: 1,
                    }),
                    ownership: 'shared',
                  },
                },
              },
            },
            properties: [
              schema.elementProperty(
                'copyId',
                property.string({ generate: nextCopyId }),
                {
                  copy: 'drop',
                  role: 'metadata',
                  target: target.types(['synced-block']),
                  typeChange: 'preserve-if-allowed',
                }
              ),
            ],
          },
          'syncedBlocks'
        ),
      ];
    },
  });

const SyncedBlock = ({
  attributes,
  element,
  slots,
}: EditorElementProps<SyncedBlockElement>) => {
  const editor = useEditor();
  const path = usePath();
  const nextCopyId = useContext(CopyIdContext);
  const bodyRoot = element.childRoots.body;
  const isOriginal = element.copyId === 'original';

  const duplicate = () => {
    if (!path) {
      return;
    }

    editor.update((tx) => {
      tx.run(InsertNodes, {
        nodes: createSyncedBlock(bodyRoot, nextCopyId()),
        options: {
          at: getNextSiblingPath(path),
        },
      });
    });
  };

  const unsync = () => {
    if (!path) {
      return;
    }

    editor.update((tx) => {
      rootsFork(tx, nextSyncedBlockRoot(), { at: path, slot: 'body' });
      nodesSet(tx, { copyId: nextCopyId() }, { at: path });
    });
  };

  const keepEditorFocus = (event: PointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
  };

  return (
    <section
      {...attributes}
      className="editor-synced-blocks-synced-block"
      data-editor-synced-block
      data-editor-synced-root={bodyRoot}
    >
      <div
        className="editor-synced-blocks-synced-block-toolbar"
        contentEditable={false}
      >
        <span>{isOriginal ? 'Editing original' : 'Editing synced copy'}</span>
        <span className="editor-synced-blocks-synced-block-actions">
          <Button
            aria-label="Duplicate synced block"
            className="editor-synced-blocks-synced-block-button"
            onClick={duplicate}
            onPointerDown={keepEditorFocus}
          >
            <Icon>content_copy</Icon>
          </Button>
          <Button
            aria-label="Unsync synced block"
            className="editor-synced-blocks-synced-block-button"
            onClick={unsync}
            onPointerDown={keepEditorFocus}
          >
            <Icon>link_off</Icon>
          </Button>
        </span>
      </div>
      {slots.contentRoot('body', {
        ariaLabel: `Synced block ${element.copyId} content`,
        className: 'editor-synced-blocks-synced-block-body',
        placeholder: 'Empty synced block',
      })}
    </section>
  );
};

const InsertSyncedBlockButton = () => {
  const editor = useRootEditor();
  const nextCopyId = useContext(CopyIdContext);

  return (
    <Button
      aria-label="Insert synced block"
      className="editor-synced-blocks-synced-block-button"
      onClick={() => {
        const bodyRoot = nextSyncedBlockRoot();

        editor.update((tx) => {
          rootsCreate(tx, bodyRoot, createSyncedBlockBody());
          nodesInsert(tx, createSyncedBlock(bodyRoot, nextCopyId()));
        });
      }}
      onPointerDown={(event: PointerEvent<HTMLButtonElement>) => {
        event.preventDefault();
      }}
    >
      <Icon>sync_alt</Icon>
    </Button>
  );
};

const SYNCED_BLOCKS_DOM_SPEC = {
  element: (element: Parameters<typeof richTextBlock>[0]) =>
    element.type === 'synced-block' ? null : richTextBlock(element),
};

const SYNCED_BLOCKS_STAGES = [
  nodeViews({
    components: { 'synced-block': SyncedBlock },
  }),
];

export default SyncedBlocksExample;
