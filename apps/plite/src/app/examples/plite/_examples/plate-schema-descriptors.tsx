'use client';

import {
  HtmlPlugin,
  ContentSlice,
  property,
  schema,
  childrenGet,
  htmlParseSlice,
  insertClipboardData,
  valueReplace,
} from 'platejs';
import { writeDataTransferFragment } from 'platejs/dom';
import { MarkdownPlugin } from 'platejs/markdown';
import { ImagePlugin, MediaEmbedPlugin } from 'platejs/media';
import {
  BoldPlugin,
  FontSizePlugin,
  CodeBlockPlugin,
  LinkPlugin,
  ListPlugin,
  definePlugin,
  ParagraphPlugin,
  EditorRoot,
  EditorContent,
  useEditor,
  useEditorSelector,
  useCreateEditor as useProductEditor,
} from 'platejs/react';
import { TablePlugin } from 'platejs/table/react';
import { useState } from 'react';

const CODEC_PROOF_FORMAT = 'application/x-plate-codec-proof';

type CodecProofPayload = {
  kind: 'block' | 'code' | 'delegate' | 'inline' | 'throw';
};

type CodecProofPluginState = {
  label: string;
};

const parseCodecProofPayload = (data: string): CodecProofPayload =>
  JSON.parse(data) as CodecProofPayload;

const CodecProofFallbackPlugin = definePlugin('codecProofFallback', {
  dataTransferFormats: [
    {
      mimeType: CODEC_PROOF_FORMAT,
      scope: 'document',
      decode: ({ data }: { readonly data: string }) => {
        const { kind } = parseCodecProofPayload(data);

        if (kind !== 'delegate' && kind !== 'throw') return null;

        return ContentSlice.closed([
          {
            children: [{ text: `fallback:${kind}` }],
            type: 'paragraph',
          },
        ]);
      },
    },
  ],
});

const codecProofInitialState: CodecProofPluginState = {
  label: 'initial',
};

const CodecProofPlugin = definePlugin('codecProof', {
  initialState: codecProofInitialState,
  dataTransferFormats: [
    {
      mimeType: CODEC_PROOF_FORMAT,
      priority: 20,
      scope: 'document',
      decode: ({
        data,
        pluginState,
        registry,
      }: {
        readonly data: string;
        readonly pluginState: CodecProofPluginState;
        readonly registry: {
          readonly type: (plugin: unknown) => string | undefined;
        };
      }) => {
        const { kind } = parseCodecProofPayload(data);
        const { label } = pluginState;

        if (kind === 'delegate') return null;
        if (kind === 'throw') {
          throw new Error('Expected Plate codec browser proof failure.');
        }
        if (kind === 'inline') {
          return ContentSlice.fromJSON({
            content: [
              {
                children: [{ bold: true, text: `${label}:inline` }],
                type: 'paragraph',
              },
            ],
            openEnd: 1,
            openStart: 1,
          });
        }
        if (kind === 'code') {
          return ContentSlice.fromJSON({
            content: [
              {
                children: [{ text: `${label}:code` }],
                type: registry.type(CodeBlockPlugin) ?? 'code_block',
              },
            ],
            openEnd: 1,
            openStart: 1,
          });
        }

        return ContentSlice.closed([
          {
            children: [{ text: `${label}:block-a` }],
            type: 'paragraph',
          },
          {
            children: [{ text: `${label}:block-b` }],
            type: 'paragraph',
          },
        ]);
      },
      encode: ({
        pluginState,
        slice,
      }: {
        readonly pluginState: CodecProofPluginState;
        readonly slice: unknown;
      }) =>
        JSON.stringify({
          label: pluginState.label,
          slice,
        }),
    },
  ],
});

const AdvancedMarkPlugin = definePlugin('schemaAdvanced', {
  schema: {
    mark: {
      inclusive: false,
      property: property.string(),
      split: 'preserve',
      typeChange: 'preserve-if-allowed',
    },
  },
  formats: ({ defineFormats }) =>
    defineFormats({
      html: {
        decode: ({ element }) =>
          element.getAttribute('data-schema-advanced') ?? undefined,
        encode: ({ value }) => ({
          attributes: { 'data-schema-advanced': value },
          tag: 'mark',
        }),
        match: [{ attributes: { 'data-schema-advanced': true } }],
      },
    }),

  component: 'mark',
});

const ApplicationSectionPlugin = definePlugin('applicationSection', {
  schema: {
    element: {
      content: schema.content.element(ParagraphPlugin, { min: 1 }),
    },
  },
  component: 'section',
});

const ApplicationRootSchema = {
  root: schema.content.element(ApplicationSectionPlugin, { min: 1 }),
} as const;

const PlateSchemaDescriptorControls = () => {
  const editor = useEditor();
  const [codecLabel, setCodecLabel] = useState('initial');
  const [encodedSlice, setEncodedSlice] = useState('');
  const document = useEditorSelector((innerEditor) =>
    JSON.stringify(childrenGet(innerEditor))
  );
  const advancedMark = editor.state.schema.property({
    key: editor.plugin(AdvancedMarkPlugin).schema.key,
    placement: 'text',
  });
  const insertCodecProof = (kind: CodecProofPayload['kind']) => {
    const data = new DataTransfer();

    data.setData(CODEC_PROOF_FORMAT, JSON.stringify({ kind }));
    insertClipboardData(editor, data);
  };
  const insertMarkdownMime = () => {
    const data = new DataTransfer();

    data.setData('text/markdown', '**Markdown MIME**');
    data.setData('text/plain', 'plain loser');
    insertClipboardData(editor, data);
  };
  const resetInlineTarget = () => {
    editor.update((tx) => {
      valueReplace(tx, {
        children: [
          {
            children: [{ text: 'left  right' }],
            type: 'paragraph',
          },
        ],
        selection: {
          anchor: { offset: 5, path: [0, 0] },
          focus: { offset: 5, path: [0, 0] },
          kind: 'text',
        },
      });
    });
  };
  const resetBlockTarget = () => {
    editor.update((tx) => {
      valueReplace(tx, {
        children: [{ children: [{ text: '' }], type: 'paragraph' }],
        selection: {
          anchor: { offset: 0, path: [0, 0] },
          focus: { offset: 0, path: [0, 0] },
          kind: 'text',
        },
      });
    });
  };
  const loadRichDescriptorDocument = () => {
    editor.update((tx) => {
      valueReplace(tx, {
        children: [
          {
            children: [
              {
                bold: true,
                schemaAdvanced: 'rich-proof',
                text: 'Rich descriptor text',
              },
              { text: ' with ' },
              {
                children: [{ text: 'a link' }],
                target: '_self',
                type: editor.plugin(LinkPlugin).schema.type,
                url: 'https://example.com/docs',
              },
            ],
            type: 'paragraph',
          },
          {
            children: [{ text: 'Modern list item' }],
            indent: 1,
            listType: 'bulleted',
            type: 'paragraph',
          },
          {
            children: [
              {
                children: [
                  {
                    backgroundColor: '#fef3c7',
                    borders: {
                      bottom: {
                        color: '#92400e',
                        width: 2,
                        style: 'solid',
                      },
                    },
                    children: [
                      {
                        children: [{ text: 'Table cell' }],
                        type: 'paragraph',
                      },
                    ],
                    type: 'tableCell',
                  },
                ],
                height: 44,
                type: 'tableRow',
              },
            ],
            columnWidths: [180],
            marginLeft: 12,
            type: 'table',
          },
          {
            children: [{ text: 'const codec = true;\n' }],
            language: 'typescript',
            type: editor.plugin(CodeBlockPlugin).schema.type,
          },
          {
            alt: 'Plate codec image',
            children: [{ text: 'Image caption' }],
            naturalHeight: 180,
            naturalWidth: 320,
            type: editor.plugin(ImagePlugin).schema.type,
            url: 'https://example.com/plate-codec.png',
            width: '50%',
          },
          {
            children: [{ text: 'Media caption' }],
            provider: 'youtube',
            sourceUrl: 'https://www.youtube.com/watch?v=M7lc1UVf-VE',
            type: editor.plugin(MediaEmbedPlugin).schema.type,
            url: 'https://www.youtube.com/embed/M7lc1UVf-VE',
            width: 480,
          },
        ],
        selection: null,
      });
    });
  };
  const resetCodeTarget = () => {
    editor.update((tx) => {
      valueReplace(tx, {
        children: [
          {
            children: [{ text: 'left  right' }],
            type: editor.plugin(CodeBlockPlugin).schema.type,
          },
        ],
        selection: {
          anchor: { offset: 5, path: [0, 0] },
          focus: { offset: 5, path: [0, 0] },
          kind: 'text',
        },
      });
    });
  };
  const encodeRootedSlice = () => {
    const data = new DataTransfer();

    writeDataTransferFragment(
      editor,
      data,
      ContentSlice.fromJSON({
        content: [
          {
            children: [{ text: 'main' }],
            type: 'paragraph',
          },
        ],
        openEnd: 0,
        openStart: 0,
        roots: {
          notes: [
            {
              children: [{ text: 'named' }],
              type: 'paragraph',
            },
          ],
          'projected:body': [
            {
              children: [{ text: 'projected' }],
              type: 'paragraph',
            },
          ],
        },
      })
    );
    setEncodedSlice(data.getData(CODEC_PROOF_FORMAT));
  };

  return (
    <>
      <div className="flex flex-wrap gap-2" contentEditable={false}>
        <button
          className="rounded border px-3 py-1"
          onClick={() => {
            const result = htmlParseSlice(
              editor,
              '<p><strong><span style="font-size: 22px"><mark data-schema-advanced="proof">Descriptor proof</mark></span></strong></p>'
            );

            if (!result.ok) return;

            editor.update((tx) => {
              valueReplace(tx, {
                children: result.slice.content,
                selection: null,
              });
            });
          }}
          type="button"
        >
          Import Plate descriptor HTML
        </button>
        <button
          className="rounded border px-3 py-1"
          onClick={loadRichDescriptorDocument}
          type="button"
        >
          Load rich descriptor document
        </button>
        <button
          className="rounded border px-3 py-1"
          onClick={resetInlineTarget}
          type="button"
        >
          Reset inline codec target
        </button>
        <button
          className="rounded border px-3 py-1"
          onClick={resetBlockTarget}
          type="button"
        >
          Reset block codec target
        </button>
        <button
          className="rounded border px-3 py-1"
          onClick={resetCodeTarget}
          type="button"
        >
          Reset code codec target
        </button>
        <button
          className="rounded border px-3 py-1"
          onClick={insertMarkdownMime}
          type="button"
        >
          Import Markdown MIME
        </button>
        {(
          [
            ['Import inline codec slice', 'inline'],
            ['Import block codec slice', 'block'],
            ['Import code codec slice', 'code'],
            ['Import delegated codec slice', 'delegate'],
            ['Import throwing codec slice', 'throw'],
          ] as const
        ).map(([label, kind]) => (
          <button
            className="rounded border px-3 py-1"
            key={kind}
            onClick={() => {
              insertCodecProof(kind);
            }}
            type="button"
          >
            {label}
          </button>
        ))}
        <button
          className="rounded border px-3 py-1"
          onClick={() => {
            editor.plugin(CodecProofPlugin).store.set({ label: 'replacement' });
            setCodecLabel('replacement');
          }}
          type="button"
        >
          Use replacement codec state
        </button>
        <button
          className="rounded border px-3 py-1"
          onClick={encodeRootedSlice}
          type="button"
        >
          Encode rooted Plate slice
        </button>
      </div>
      <output data-test-id="plate-schema-descriptor-policy">
        {advancedMark
          ? [
              advancedMark.value.kind,
              advancedMark.lifecycle.inclusive,
              advancedMark.lifecycle.split,
              advancedMark.lifecycle.typeChange,
            ].join(':')
          : 'missing'}
      </output>
      <output data-test-id="plate-codec-label">{codecLabel}</output>
      <output className="sr-only" data-test-id="plate-codec-encoded-slice">
        {encodedSlice}
      </output>
      <output className="sr-only" data-test-id="plate-schema-document">
        {document}
      </output>
    </>
  );
};

const ApplicationRootControls = () => {
  const editor = useEditor();
  const document = useEditorSelector((innerEditor) =>
    JSON.stringify(childrenGet(innerEditor))
  );

  return (
    <>
      <button
        className="w-fit rounded border px-3 py-1"
        contentEditable={false}
        onClick={() => {
          const result = htmlParseSlice(
            editor,
            '<span>HTML inside the application root</span>'
          );

          if (!result.ok) return;

          editor.update((tx) => {
            valueReplace(tx, {
              children: result.slice.content,
              selection: null,
            });
          });
        }}
        type="button"
      >
        Import HTML into application root
      </button>
      <output
        className="sr-only"
        data-test-id="plate-application-root-document"
      >
        {document}
      </output>
    </>
  );
};

const ApplicationRootEditor = () => {
  const editor = useProductEditor({
    plugins: [HtmlPlugin, ApplicationSectionPlugin],
    schema: ApplicationRootSchema,
  });

  return (
    <EditorRoot editor={editor}>
      <div className="mt-4 flex flex-col gap-2">
        <ApplicationRootControls />
        <EditorContent
          aria-label="Application root schema editor"
          className="min-h-24 rounded border p-3"
          id="plate-application-root-editor"
        />
      </div>
    </EditorRoot>
  );
};

const PlateSchemaDescriptorsExample = () => {
  const editor = useProductEditor({
    plugins: [
      HtmlPlugin,
      ParagraphPlugin.configure({
        component: 'article',
      }),
      BoldPlugin,
      FontSizePlugin,
      AdvancedMarkPlugin,
      LinkPlugin,
      ListPlugin,
      TablePlugin,
      CodeBlockPlugin,
      ImagePlugin,
      MediaEmbedPlugin,
      CodecProofFallbackPlugin,
      CodecProofPlugin,
      MarkdownPlugin.configure({
        initialState: {
          plainMarks: ['fontSize', 'schemaAdvanced'],
        },
      }),
    ],
    initialValue: [{ children: [{ text: '' }], type: 'paragraph' }],
  });

  return (
    <>
      <EditorRoot editor={editor}>
        <div className="flex flex-col gap-2">
          <PlateSchemaDescriptorControls />
          <EditorContent
            aria-label="Plate schema descriptor editor"
            className="min-h-24 rounded border p-3"
            id="plate-schema-descriptor-editor"
          />
        </div>
      </EditorRoot>
      <ApplicationRootEditor />
    </>
  );
};

export default PlateSchemaDescriptorsExample;
