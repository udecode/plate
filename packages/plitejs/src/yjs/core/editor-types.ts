import type { getEditorRuntimeOwner } from '../../core/editor-runtime';

export type YjsEditorInput = Parameters<typeof getEditorRuntimeOwner>[0];
export type YjsEditor = ReturnType<typeof getEditorRuntimeOwner>;
