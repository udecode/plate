'use client';

import {
  ContentSlice,
  childrenGet,
  getPluginStore,
  insertClipboardData,
  pluginElementType,
  valueReplace,
} from 'platejs';
import { writeDataTransferFragment } from 'platejs/dom';
import { parseHtml } from 'platejs/html';
import { ImagePlugin, MediaEmbedPlugin } from 'platejs/media';
import {
  CodeBlockPlugin,
  LinkPlugin,
  useEditor,
  useEditorSelector,
} from 'platejs/react';
import { useState } from 'react';

import {
  AdvancedMarkPlugin,
  CODEC_PROOF_FORMAT,
  CodecProofPlugin,
  type CodecProofPayload,
} from './plugins';

export const PlateSchemaDescriptorControls = () => {
  const editor = useEditor();
  const [codecLabel, setCodecLabel] = useState('initial');
  const [encodedSlice, setEncodedSlice] = useState('');
  const document = useEditorSelector((innerEditor) =>
    JSON.stringify(childrenGet(innerEditor))
  );
  const advancedMark = editor.state.schema.property({
    key: AdvancedMarkPlugin.key,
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
                type: pluginElementType(editor, LinkPlugin),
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
            type: pluginElementType(editor, CodeBlockPlugin),
          },
          {
            alt: 'Plate codec image',
            children: [{ text: 'Image caption' }],
            naturalHeight: 180,
            naturalWidth: 320,
            type: pluginElementType(editor, ImagePlugin),
            url: 'https://example.com/plate-codec.png',
            width: '50%',
          },
          {
            children: [{ text: 'Media caption' }],
            provider: 'youtube',
            sourceUrl: 'https://www.youtube.com/watch?v=M7lc1UVf-VE',
            type: pluginElementType(editor, MediaEmbedPlugin),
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
            type: pluginElementType(editor, CodeBlockPlugin),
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
            const result = parseHtml(
              '<p><strong><span style="font-size: 22px"><mark data-schema-advanced="proof">Descriptor proof</mark></span></strong></p>',
              editor,
              { slice: true }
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
            getPluginStore(editor, CodecProofPlugin).set({
              label: 'replacement',
            });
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
