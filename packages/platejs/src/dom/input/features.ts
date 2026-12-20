import type { CompiledKit, Editor } from '../../core';
import type { InputHandlers } from './handler-types';
import type { TableHandlers } from './table-types';

export type Features = {
  readonly table?: TableHandlers;
} & Partial<
  Pick<
    InputHandlers,
    | 'getUploadSubmitFn'
    | 'handleDroppedFilesUpload'
    | 'handleCodeBlockPointerDown'
    | 'findInlineLinkEndExit'
    | 'insertTextExitingInlineLink'
  >
>;

const compiled = new WeakMap<CompiledKit, Features>();

export function inputFeatures(editor: Editor) {
  const { kit } = editor;
  let handlers = compiled.get(kit);
  if (!handlers) {
    handlers = {};
    for (const entry of kit.slots.get('inputHandlers') ?? []) {
      Object.assign(handlers, entry.component);
    }
    compiled.set(kit, handlers);
  }
  return handlers;
}
