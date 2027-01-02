import type { Editor } from '../core';

/** Mock DOM host surface installed on an editor in headless unit tests. */
export interface MockDOMHostApi {
  readonly blur: () => void;
  readonly drag?: Readonly<Record<string, unknown>>;
  readonly editable: () => HTMLElement | null;
  readonly findEventRange: (...args: unknown[]) => unknown;
  readonly focus: () => boolean;
  readonly isComposing: () => boolean;
  readonly isFocused: () => boolean;
  readonly isReadOnly: () => boolean;
  readonly resolveDOMNode: (...args: unknown[]) => unknown;
  readonly resolveDOMPoint: (...args: unknown[]) => unknown;
  readonly resolveDOMRange: (...args: unknown[]) => Range | null;
  readonly resolveEventRange: (...args: unknown[]) => unknown;
  readonly resolveNode: (...args: unknown[]) => unknown;
  readonly resolvePoint: (...args: unknown[]) => unknown;
  readonly resolveRange: (...args: unknown[]) => unknown;
  readonly resolveRangeRect: (...args: unknown[]) => DOMRect | null;
  readonly resolveWindow: () => (Window & typeof globalThis) | null;
  readonly reveal: () => boolean;
  readonly root: () => HTMLElement | null;
  readonly scroll: () => HTMLElement | null;
  readonly scrollIntoView: () => () => void;
  readonly select: (...args: unknown[]) => void;
  readonly toDOMNode: (...args: unknown[]) => HTMLElement | null;
  readonly toDOMRange: (...args: unknown[]) => Range | null;
  readonly toEditorRange: (...args: unknown[]) => unknown;
  readonly toNode: (...args: unknown[]) => unknown;
  readonly toPath: (...args: unknown[]) => readonly number[] | null;
}

const NOOP = () => {};
const NOOP_NULL = () => null;
const NOOP_FALSE = () => false;

const MOCK_HOSTS = new WeakMap<Editor, MockDOMHostApi>();

const createBaseMockDOMHost = (): MockDOMHostApi => ({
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

/** Reads the active mock DOM host overrides registered for `editor`, if any. */
export function getMockDOMHost(editor: Editor): MockDOMHostApi | undefined {
  return MOCK_HOSTS.get(editor);
}

/** Registers a typed mock DOM host on `editor` for headless tests and returns a disposer. */
export function mockDOMHost(
  editor: Editor,
  overrides: Partial<MockDOMHostApi> = {}
): { readonly dispose: () => void; readonly port: MockDOMHostApi } {
  const existing = MOCK_HOSTS.get(editor);
  const base = existing ?? createBaseMockDOMHost();
  const port: MockDOMHostApi = {
    ...base,
    ...overrides,
    ...(base.drag || overrides.drag
      ? {
          drag: {
            ...base.drag,
            ...overrides.drag,
          },
        }
      : {}),
  };

  MOCK_HOSTS.set(editor, port);
  return {
    dispose: () => {
      if (MOCK_HOSTS.get(editor) !== port) return;
      if (existing) MOCK_HOSTS.set(editor, existing);
      else MOCK_HOSTS.delete(editor);
    },
    port,
  };
}
