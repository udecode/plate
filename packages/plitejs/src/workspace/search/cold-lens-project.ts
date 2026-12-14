import { ensureCoreEditorHydrated } from '../../core/create-core-editor';
import { projectDocumentWithLens } from '../../core/lens-change-project';
import { createEditor } from '../../create-editor';
import type { Editor, EditorDocumentValue } from '../../interfaces/editor';
import type { EditorLens } from '../../interfaces/lens';
import type { DocId } from '../types';
import type { WorkspaceRuntimeHost } from '../workspace-host';

export const projectColdDocumentWithLens = (
  host: WorkspaceRuntimeHost | undefined,
  docId: DocId,
  rawDoc: EditorDocumentValue,
  effectiveLens: EditorLens
): EditorDocumentValue => {
  const scratch = ensureCoreEditorHydrated(
    host
      ? host.createDetachedEditor(docId, rawDoc)
      : createEditor({ initialValue: rawDoc })
  ) as unknown as Editor;

  try {
    return projectDocumentWithLens(scratch, rawDoc, effectiveLens)
      .document as unknown as EditorDocumentValue;
  } finally {
    scratch.destroy();
  }
};
