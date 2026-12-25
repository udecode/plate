'use client';

import { cn } from 'cn';
import { schemaContribution } from 'platejs';
import {
  type EditorElementProps,
  definePlugin,
  EditorRoot,
  EditorElement,
  useCreateEditor,
  useEditorFocused,
  useElementSelected,
} from 'platejs/react';

import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { EditorKit } from '@/registry/components/editor/plugins';
import { TabbableKit } from '@/registry/components/editor/tabbable';

import { tabbableValue } from './values/tabbable-value';

const TabbableElementPlugin = definePlugin({
  key: 'tabbableElement',
  build() {
    return [
      schemaContribution({ element: { void: 'block' } }, 'tabbableElement'),
    ];
  },
});

export default function TabbableDemo() {
  const editor = useCreateEditor({
    plugins: [
      ...EditorKit,
      ...TabbableKit,
      TabbableElementPlugin.configure({ component: TabbableElement }),
    ],
    initialValue: tabbableValue,
  });

  return (
    <EditorRoot editor={editor}>
      <EditorFrame className="h-[650px]">
        <EditorContainer>
          <Editor />
        </EditorContainer>
        <div className="flex items-center justify-end border-t px-4 py-2">
          <button
            className="inline-flex h-8 items-center rounded-md border bg-background px-3 text-sm font-medium hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            type="button"
          >
            After editor
          </button>
        </div>
      </EditorFrame>
    </EditorRoot>
  );
}

export function TabbableElement({
  children,
  ...props
}: EditorElementProps<typeof TabbableElementPlugin>) {
  const selected = useElementSelected();
  const focused = useEditorFocused();

  return (
    <EditorElement {...props}>
      <div
        className={cn(
          'mb-2 p-2',
          selected && focused
            ? 'border-2 border-blue-500'
            : 'border border-gray-200'
        )}
        contentEditable={false}
      >
        <p>This is a void element.</p>
        <button type="button">Button 1</button>{' '}
        <button type="button">Button 2</button>
      </div>
      {children}
    </EditorElement>
  );
}
