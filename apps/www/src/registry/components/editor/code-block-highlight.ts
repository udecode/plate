import {
  CodeBlockPlugin,
  type CodeHighlightLowlight,
  CodeHighlightPlugin,
  type CodeHighlightPluginState,
  decoration,
  type Editor,
  getPluginStore,
  type ViewId,
} from 'platejs';

const readRegister = (lowlight: CodeHighlightLowlight | null | undefined) =>
  lowlight && 'register' in lowlight && typeof lowlight.register === 'function'
    ? lowlight.register
    : undefined;

const cloneLowlightReference = (
  latest: CodeHighlightLowlight
): CodeHighlightLowlight => {
  const proto = Object.getPrototypeOf(latest);

  return proto === Object.prototype || proto === null
    ? { ...latest }
    : Object.assign(Object.create(proto), latest);
};

const pending = new WeakMap<Editor, Set<string>>();

export function loadCodeBlockLowlight(editor: Editor, language: unknown) {
  const store = getPluginStore(editor, CodeHighlightPlugin);
  const readState = () => store.get() as Partial<CodeHighlightPluginState>;
  const { defaultLanguage, lowlight } = readState();
  const name =
    (typeof language === 'string' && language) || defaultLanguage || '';
  if (
    lowlight &&
    (!name || lowlight.registered(name) || !readRegister(lowlight))
  ) {
    return;
  }

  const requests = pending.get(editor) ?? new Set<string>();
  const key = lowlight ? name : '';
  if (requests.has(key)) return;
  pending.set(editor, requests);
  requests.add(key);

  void import('./code-block-lowlight')
    .then(
      async ({ createCodeBlockLowlight, loadCodeBlockLanguage }) => {
        if (!lowlight) {
          if (!readState().lowlight) {
            store.set({ lowlight: createCodeBlockLowlight() });
          }
          return;
        }

        await loadCodeBlockLanguage(lowlight, name);
        const latest = readState().lowlight;
        if (
          latest &&
          readRegister(latest) === readRegister(lowlight) &&
          lowlight.registered(name)
        ) {
          store.set({ lowlight: cloneLowlightReference(latest) });
        }
      },
      () => {}
    )
    .finally(() => requests.delete(key));
}

const editors = new WeakMap<ViewId, Editor>();

// A diff or custom node view can replace CodeBlockElement. The highlight
// plugin observes the same store and invalidates its tokens on registration.
export const CodeBlockHighlightKit = [
  CodeHighlightPlugin,
  decoration({
    pluginKey: CodeHighlightPlugin.key,
    block: (node, { id }) => {
      if (node.type === CodeBlockPlugin.key) {
        const editor = editors.get(id);
        if (editor) loadCodeBlockLowlight(editor, node.language || node.lang);
      }
      return [];
    },
    observe({ editor, id }) {
      editors.set(id, editor);
      return () => {
        editors.delete(id);
      };
    },
  }),
] as const;
