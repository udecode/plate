import {
  type CodecEntry,
  ContentSlice,
  componentFacet,
  dataTransferFormatFacet,
  getPluginStore,
  htmlRule,
  pluginStoreFacet,
  property,
  provide,
  schema,
  schemaContribution,
} from 'platejs';
import { CodeBlockPlugin, ParagraphPlugin, definePlugin } from 'platejs/react';

export const CODEC_PROOF_FORMAT = 'application/x-plate-codec-proof';

export type CodecProofPayload = {
  kind: 'block' | 'code' | 'delegate' | 'inline' | 'throw';
};

export type CodecProofPluginState = {
  label: string;
};

const parseCodecProofPayload = (data: string): CodecProofPayload =>
  JSON.parse(data) as CodecProofPayload;

export const CodecProofFallbackPlugin = definePlugin({
  key: 'codecProofFallback',
  build: () => [
    provide(dataTransferFormatFacet, {
      mimeType: CODEC_PROOF_FORMAT,
      scope: 'document',
      decode: ({ data }) => {
        const { kind } = parseCodecProofPayload(data);

        if (kind !== 'delegate' && kind !== 'throw') return null;

        return ContentSlice.closed([
          {
            children: [{ text: `fallback:${kind}` }],
            type: 'paragraph',
          },
        ]);
      },
    }),
  ],
});

const codecProofInitialState: CodecProofPluginState = {
  label: 'initial',
};

export const CodecProofPlugin = definePlugin({
  key: 'codecProof',
  build: () => [
    provide(pluginStoreFacet, {
      key: 'codecProof',
      initialState: codecProofInitialState,
    }),
    provide(dataTransferFormatFacet, {
      mimeType: CODEC_PROOF_FORMAT,
      priority: 20,
      scope: 'document',
      decode: ({ data, editor, pluginState, registry }) => {
        const { kind } = parseCodecProofPayload(data);
        const { label } =
          (pluginState as CodecProofPluginState | undefined) ??
          getPluginStore<CodecProofPluginState>(editor, 'codecProof').get();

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
      encode: ({ editor, pluginState, slice }) => {
        const state =
          (pluginState as CodecProofPluginState | undefined) ??
          getPluginStore<CodecProofPluginState>(editor, 'codecProof').get();

        return JSON.stringify({
          label: state.label,
          slice,
        });
      },
    }),
  ],
});

export const AdvancedMarkPlugin = definePlugin({
  key: 'schemaAdvanced',
  build: () => [
    schemaContribution(
      {
        mark: {
          inclusive: false,
          property: property.string(),
          split: 'preserve',
          typeChange: 'preserve-if-allowed',
        },
      },
      'schemaAdvanced'
    ),
    htmlRule(
      'schemaAdvanced',
      {
        decode: ({ element }: { readonly element: Element }) =>
          element.getAttribute('data-schema-advanced') ?? undefined,
        encode: ({ value }: { readonly value: string }) => ({
          attributes: { 'data-schema-advanced': value },
          tag: 'mark',
        }),
        match: [{ attributes: { 'data-schema-advanced': true } }],
      } as unknown as CodecEntry,
      true
    ),
    provide(componentFacet, {
      component: 'mark',
      pluginKey: 'schemaAdvanced',
      type: 'schemaAdvanced',
    }),
  ],
});

export const ApplicationSectionPlugin = definePlugin({
  key: 'applicationSection',
  build() {
    return [
      schemaContribution(
        {
          element: {
            content: schema.content.element(ParagraphPlugin, { min: 1 }),
          },
        },
        'applicationSection'
      ),
      provide(componentFacet, {
        component: 'section',
        pluginKey: 'applicationSection',
        type: 'applicationSection',
      }),
    ];
  },
});

export const ApplicationRootSchema = {
  root: schema.content.element(ApplicationSectionPlugin, { min: 1 }),
} as const;
