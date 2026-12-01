import { type Editor, createEditor } from 'platejs';
import type { TestEditorFixture } from 'platejs/testing';

export {
  createEditorArbitrary,
  type EditorArbitrary,
  type EditorArbitraryOptions,
  type EditorArbitraryPropertyContext,
} from './arbitrary';

export {
  createDataTransfer,
  createHyperscript,
  elements,
  hjsx,
  jsx,
  jsxt,
  projectTestSelectionRange,
  type TestEditor,
  type TestEditorFixture,
  voidChildren,
} from 'platejs/testing';

/**
 * Create a headless Plate editor initialized from a hyperscript test fixture.
 */
export const createEditorFromFixture = (fixture: TestEditorFixture): Editor =>
  createEditor({
    initialSelection: fixture.selection,
    ...(fixture.children.length > 0 ? { initialValue: fixture.children } : {}),
  });
