import {
  DOMHostPort,
  type DOMHostPortApi,
  type Editor,
  isDocumentSession,
} from '../core';
import { getRawSession, unwrapParentEditor } from '../core/commit-pipeline';
import { clearViewLocalPort, setViewLocalPort } from '../core/view-local-ports';

const NOOP = () => {};
const NOOP_NULL = () => null;
const NOOP_FALSE = () => false;

const createBaseMockDOMHost = (): DOMHostPortApi => ({
  blur: NOOP,
  editable: NOOP_NULL,
  findEventRange: NOOP_NULL,
  focus: () => true,
  isComposing: NOOP_FALSE,
  isFocused: NOOP_FALSE,
  isReadOnly: NOOP_FALSE,
  resolveDOMNode: NOOP_NULL,
  resolveDOMPoint: NOOP_NULL,
  resolveDOMRange: NOOP_NULL,
  resolveEventRange: NOOP_NULL,
  resolveNode: NOOP_NULL,
  resolvePoint: NOOP_NULL,
  resolveRange: NOOP_NULL,
  resolveRangeRect: NOOP_NULL,
  resolveWindow: NOOP_NULL,
  reveal: NOOP_FALSE,
  root: NOOP_NULL,
  scroll: NOOP_NULL,
  scrollIntoView: () => NOOP,
  select: NOOP,
  toDOMNode: NOOP_NULL,
  toDOMRange: NOOP_NULL,
  toEditorRange: NOOP_NULL,
  toNode: NOOP_NULL,
  toPath: NOOP_NULL,
});

/** Registers a typed mock `DOMHostPort` on `editor` for headless tests and returns a disposer. */
export function mockDOMHost(
  editor: Editor,
  overrides: Partial<DOMHostPortApi> & {
    readonly drag?: Record<string, unknown>;
  } = {}
): { readonly dispose: () => void; readonly port: DOMHostPortApi } {
  const isView = unwrapParentEditor(editor) !== editor;
  const existing = isView ? undefined : editor.getPort(DOMHostPort);
  const base = existing ?? createBaseMockDOMHost();
  const port: DOMHostPortApi = {
    ...base,
    ...overrides,
    ...(base.drag || overrides.drag
      ? {
          drag: {
            ...(base.drag as Record<string, unknown> | undefined),
            ...overrides.drag,
          },
        }
      : {}),
  };

  if (isView) {
    setViewLocalPort(editor, DOMHostPort, port);
    return {
      dispose: () => {
        if (existing) {
          setViewLocalPort(editor, DOMHostPort, existing);
        } else {
          clearViewLocalPort(editor, DOMHostPort, port);
        }
      },
      port,
    };
  }

  const session = getRawSession(editor);
  if (isDocumentSession(session)) {
    session.replacePort(DOMHostPort, port);
    return {
      dispose: () => {
        if (existing) {
          session.replacePort(DOMHostPort, existing);
        } else {
          session.unregisterPort(DOMHostPort, port);
        }
      },
      port,
    };
  }

  return { dispose: NOOP, port };
}
