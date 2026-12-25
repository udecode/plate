'use client';

import { HtmlPlugin } from 'platejs';
import { MarkdownPlugin } from 'platejs/markdown';
import { ImagePlugin, MediaEmbedPlugin } from 'platejs/media';
import {
  BoldPlugin,
  CodeBlockPlugin,
  EditorContent,
  EditorRoot,
  FontSizePlugin,
  LinkPlugin,
  ListPlugin,
  ParagraphPlugin,
  useCreateEditor as useProductEditor,
  nodeView,
} from 'platejs/react';
import { TablePlugin } from 'platejs/table/react';

import { ApplicationRootEditor } from './plate-schema-descriptors/application-root';
import { PlateSchemaDescriptorControls } from './plate-schema-descriptors/controls';
import {
  AdvancedMarkPlugin,
  CodecProofFallbackPlugin,
  CodecProofPlugin,
} from './plate-schema-descriptors/plugins';

const PlateSchemaDescriptorsExample = () => {
  const editor = useProductEditor({
    plugins: [
      HtmlPlugin,
      ParagraphPlugin,
      nodeView({
        component: 'article' as any,
        hydrate: 'eager',
        type: ParagraphPlugin.key,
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
