import type {
  DecorationAttributes,
  Editor as RuntimeEditor,
} from '../../facade';
import { getInternalEditorRuntimeOwner } from '../../facade';
import type { AnyBasePlugin, EditorShortcut } from '../../lib';
import type { ResolvedInputRulesMeta } from '../../lib/plugins/input-rules/inputRules.internal';
import type { CompiledPlateShortcut } from './compilePlateShortcuts';
import type { DOMHandlerProp } from './domHandlers';

export const STRUCTURAL_RULE_KEYS = [
  'break.default',
  'break.empty',
  'break.emptyLineEnd',
  'break.splitReset',
  'delete.empty',
  'delete.start',
  'merge.removeEmpty',
  'normalize.removeEmpty',
] as const;

export type StructuralRuleKey = (typeof STRUCTURAL_RULE_KEYS)[number];

export type PlatePluginCache = Readonly<{
  contentAttributes: Readonly<{
    editable: DecorationAttributes;
    readOnly: DecorationAttributes;
  }>;
  decorate: readonly string[];
  on: Readonly<{
    dom: Readonly<Partial<Record<DOMHandlerProp, readonly string[]>>>;
    pointerSelectionEnd: readonly string[];
  }>;
  inject: Readonly<{
    nodeProps: Readonly<{
      element: readonly string[];
      text: readonly string[];
    }>;
  }>;
  node: Readonly<{
    containerTypes: readonly string[];
    leafAttributeMarks: readonly string[];
    leafRenderers: readonly string[];
    textAttributeMarks: readonly string[];
    textRenderers: readonly string[];
  }>;
  slots: Readonly<{
    afterContainer: readonly string[];
    afterEditable: readonly string[];
    afterNodeChildren: readonly string[];
    beforeContainer: readonly string[];
    beforeEditable: readonly string[];
    caret: readonly string[];
    wrapContent: readonly string[];
    wrapNode: readonly string[];
    wrapNodeChildren: readonly string[];
    wrapRoot: readonly string[];
  }>;
  rules: Readonly<Record<StructuralRuleKey, readonly string[]>>;
  useViewElementAttributes: readonly string[];
}>;

type PublishedEditorShortcut = Readonly<Omit<EditorShortcut, 'target'>>;

export type PlateRuntime = Readonly<{
  genericElementToggles: readonly string[];
  inputRules: ResolvedInputRulesMeta;
  pluginCache: PlatePluginCache;
  pluginList: readonly AnyBasePlugin[];
  plugins: Readonly<Record<string, AnyBasePlugin>>;
  shortcutTable: readonly CompiledPlateShortcut[];
  shortcuts: Readonly<
    Record<string, PublishedEditorShortcut | null | undefined>
  >;
  updateMethods: Readonly<Record<string, readonly string[] | undefined>>;
}>;

const CANDIDATE_PLATE_RUNTIMES = new WeakMap<object, PlateRuntime>();
const INNER_WRAP_NODE_CHILDREN = new WeakSet<object>();

export const markInnerWrapNodeChildren = <T extends object>(wrapper: T): T => {
  INNER_WRAP_NODE_CHILDREN.add(wrapper);

  return wrapper;
};

export const isInnerWrapNodeChildren = (wrapper: unknown) =>
  typeof wrapper === 'function' && INNER_WRAP_NODE_CHILDREN.has(wrapper);

export function getPlateRuntimeOwner<E extends RuntimeEditor>(editor: E): E;
export function getPlateRuntimeOwner(editor: object): RuntimeEditor;
export function getPlateRuntimeOwner(editor: object): RuntimeEditor {
  return getInternalEditorRuntimeOwner(editor as RuntimeEditor);
}

export const clearPlateRuntimeCandidate = (editor: object) => {
  CANDIDATE_PLATE_RUNTIMES.delete(getPlateRuntimeOwner(editor));
};

export const getPlateRuntimeCandidate = (editor: object) =>
  CANDIDATE_PLATE_RUNTIMES.get(getPlateRuntimeOwner(editor));

export const setPlateRuntimeCandidate = (
  editor: object,
  runtime: PlateRuntime
) => {
  CANDIDATE_PLATE_RUNTIMES.set(getPlateRuntimeOwner(editor), runtime);
};
