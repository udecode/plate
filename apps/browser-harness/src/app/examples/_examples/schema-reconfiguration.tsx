'use client';

import {
  definePlugin,
  domElementSpecFacet,
  draw,
  invariantFacet,
  nodeSchema,
  type Plugin,
  provide,
  schemaContribution,
  setPlugins,
  valueOf,
} from 'platejs/core';
import { androidKeys, lineKeys } from 'platejs/dom';
import { HistoryPlugin } from 'platejs/history';
import { HtmlPlugin } from 'platejs/html';
import {
  EditorRoot,
  PlateView,
  useCreateEditor,
  useEditor,
  useEditorSelector,
} from 'platejs/react';

type SchemaProfile =
  | 'block'
  | 'non-selectable'
  | 'read-only'
  | 'read-only-block'
  | 'void';

const buildProfilePlugin = (profile: SchemaProfile): Plugin =>
  definePlugin({
    key: 'schema-reconfiguration-profile',
    build: () => [
      schemaContribution({ roots: { notes: 'block+' } }),
      nodeSchema({ content: '(text|inline)*', type: 'line' }),
      nodeSchema({
        content: 'text*',
        inline: true,
        selectable: profile !== 'non-selectable',
        type: 'guard',
      }),
      nodeSchema(
        profile === 'void'
          ? { type: 'probe', void: true }
          : { content: 'text*', type: 'probe' }
      ),
      provide(domElementSpecFacet, {
        type: 'line',
        renderer: () => draw({ tag: 'p' }),
      }),
      provide(domElementSpecFacet, {
        type: 'guard',
        renderer: () =>
          draw({
            attrs: { 'data-test-id': 'schema-reconfiguration-guard' },
            tag: 'span',
          }),
      }),
      provide(domElementSpecFacet, {
        type: 'probe',
        renderer: () =>
          profile === 'void'
            ? draw({
                attrs: { 'data-test-id': 'schema-reconfiguration-void' },
                children: ['void probe'],
                tag: 'span',
              })
            : draw({
                attrs: {
                  ...(profile === 'read-only-block'
                    ? { 'data-probe-read-only': 'true' }
                    : {}),
                },
                tag: 'div',
              }),
      }),
      ...(profile === 'read-only' || profile === 'read-only-block'
        ? [
            provide(invariantFacet, {
              check: (start, next) =>
                JSON.stringify(start.doc.toJSON()) ===
                JSON.stringify(next.doc.toJSON())
                  ? null
                  : 'read-only-profile',
            }),
          ]
        : []),
    ],
  });

const basePlugins = (profile: SchemaProfile): readonly Plugin[] => [
  HtmlPlugin,
  HistoryPlugin,
  androidKeys,
  lineKeys,
  buildProfilePlugin(profile),
];

function SchemaControls() {
  const editor = useEditor();
  const documentJson = useEditorSelector(
    (current) => JSON.stringify(valueOf(current)),
    { dependsOn: 'document' }
  );

  return (
    <>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        {(
          [
            ['Use block schema', 'block'],
            ['Use read-only block schema', 'read-only-block'],
            ['Use void schema', 'void'],
            ['Use read-only schema', 'read-only'],
            ['Use non-selectable schema', 'non-selectable'],
          ] as const
        ).map(([label, profile]) => (
          <button
            key={profile}
            onClick={() => setPlugins(editor, basePlugins(profile))}
            type="button"
          >
            {label}
          </button>
        ))}
      </div>
      <output data-test-id="schema-reconfiguration-document" hidden>
        {documentJson}
      </output>
    </>
  );
}

const initialBlocks = () => [
  { children: [{ text: '' }], type: 'probe' },
  {
    children: [
      { text: 'before' },
      { children: [{ text: 'guard' }], type: 'guard' },
      { text: 'after' },
    ],
    type: 'line',
  },
];

export default function SchemaReconfigurationExample() {
  const editor = useCreateEditor({
    initialValue: {
      children: initialBlocks(),
      roots: { notes: initialBlocks() },
    },
    plugins: basePlugins('block'),
  });

  return (
    <EditorRoot editor={editor}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <SchemaControls />
        <PlateView
          aria-label="Primary root editor"
          id="schema-reconfiguration-main"
        />
        <EditorRoot root="notes">
          <PlateView
            aria-label="Named root editor"
            id="schema-reconfiguration-notes"
          />
        </EditorRoot>
      </div>
    </EditorRoot>
  );
}
