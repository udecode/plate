import {
  BaseUploadPlugin,
  UPLOAD_KINDS,
} from '../../../features/upload/lib/BaseUploadPlugin';
import { classifyUploadFile } from '../../../features/upload/lib/uploadRules.internal';
import type { DefinitionOf } from '../../core';
import { toReactPlugin } from '../../core';

const carriesFiles = (dataTransfer: DataTransfer | null) =>
  !!dataTransfer && Array.from(dataTransfer.types).includes('Files');

/**
 * React adapter for upload drafts. A file drop lands where the landing rules
 * admit it, at a block edge under the pointer; a drop no edge admits is
 * consumed without an upload.
 */
export const UploadPlugin = toReactPlugin(BaseUploadPlugin).extend(
  ({ schema: { type }, store }) => {
    const fileDropBlock = { children: [{ text: '' }], kind: 'file', type };

    return {
      on: {
        dragOver: ({ editor, event }) => {
          if (event.defaultPrevented || !carriesFiles(event.dataTransfer)) {
            return undefined;
          }

          const target = editor.api.dom.drag.resolveTarget(event, {
            files: fileDropBlock,
          });

          editor.api.dom.drag.indicate(target);
          // native-override: HTML5 file dragover requires preventDefault to control dropEffect and suppress the native text drop caret
          event.preventDefault();
          event.dataTransfer.dropEffect = target ? 'copy' : 'none';

          return true;
        },
        drop: ({ editor, event }) => {
          if (event.defaultPrevented || !carriesFiles(event.dataTransfer)) {
            return undefined;
          }

          const droppedFiles = Array.from(event.dataTransfer.files);
          const rules = store.get('rules');
          const fallbackKind =
            UPLOAD_KINDS.find((kind) => rules[kind] !== undefined) ?? 'file';
          const drafts = droppedFiles.map((file) => ({
            children: [{ text: '' }],
            kind: classifyUploadFile(file, rules) ?? fallbackKind,
            type,
          }));
          const target = editor.api.dom.drag.resolveTarget(event, {
            files: drafts.length > 0 ? drafts : fileDropBlock,
          });

          editor.api.dom.drag.indicate(null);
          // native-override: HTML5 file drop requires preventDefault so the browser does not navigate to the dropped file
          event.preventDefault();
          event.stopPropagation();
          if (!target || !('edge' in target)) return true;

          editor
            .plugin(BaseUploadPlugin)
            .update.submit(
              event.dataTransfer.files,
              target.edge === 'before'
                ? { before: target.key }
                : { after: target.key, replaceEmpty: true }
            );

          return true;
        },
      },
    };
  }
);

/** Definition type inferred from `UploadPlugin`. */
export type UploadDefinition = DefinitionOf<typeof UploadPlugin>;
