import { AIKit } from './ai';
import { createEditorKit } from './create-editor-kit';
import { MediaKit } from './media';

export const EditorKit = createEditorKit(AIKit, MediaKit);
