'use client';

import { childrenGet, valueReplace } from 'platejs';
import { HtmlPlugin, parseHtml } from 'platejs/html';
import {
  PlateView,
  EditorRoot,
  useCreateEditor as useProductEditor,
  useEditor,
  useEditorSelector,
} from 'platejs/react';

import { ApplicationRootSchema, ApplicationSectionPlugin } from './plugins';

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
          const result = parseHtml(
            '<span>HTML inside the application root</span>',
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

export const ApplicationRootEditor = () => {
  const editor = useProductEditor({
    plugins: [HtmlPlugin, ApplicationSectionPlugin],
    schema: ApplicationRootSchema,
  });

  return (
    <EditorRoot editor={editor}>
      <div className="mt-4 flex flex-col gap-2">
        <ApplicationRootControls />
        <PlateView
          aria-label="Application root schema editor"
          className="min-h-24 rounded border p-3"
          id="plate-application-root-editor"
        />
      </div>
    </EditorRoot>
  );
};
