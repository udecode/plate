import type {
  DecorationAttributes,
  Editor as RuntimeEditor,
} from '../../facade';
import { getInternalEditorRuntimeOwner } from '../../facade';
import type { AnyBasePlugin, EditorShortcut } from '../../lib';
import type { ResolvedInputRulesMeta } from '../../lib/plugins/input-rules/inputRules.internal';
import type { CompiledPlateShortcut } from './compilePlateShortcuts';
import type { DOMHandlerProp } from './domHandlers';

export const PLATE_SHELL_CAPABILITY = {
  AUTHORED: 1 << 0,
  BLOCK_PLACEHOLDER: 1 << 1,
  CUSTOM_VIEW_ATTRIBUTES: 1 << 2,
  INK: 1 << 3,
  LIST: 1 << 4,
  NAVIGATION_FEEDBACK: 1 << 5,
} as const;

export const SHELL_CAPABILITY_BY_PLUGIN: Readonly<Record<string, number>> = {
  authored: PLATE_SHELL_CAPABILITY.AUTHORED,
  blockPlaceholder: PLATE_SHELL_CAPABILITY.BLOCK_PLACEHOLDER,
  ink: PLATE_SHELL_CAPABILITY.INK,
  list: PLATE_SHELL_CAPABILITY.LIST,
  navigation: PLATE_SHELL_CAPABILITY.NAVIGATION_FEEDBACK,
};

type BuiltInShellAttachContext = Readonly<{
  editor: any;
  getHasEditorPlaceholder: () => boolean;
  requestPostCommitFlush: (flush: () => void) => void;
  setBlockPlaceholderSync: (sync: (() => void) | null) => void;
  store: any;
}>;

type BuiltInShellAttacher = (context: BuiltInShellAttachContext) => () => void;

const BUILT_IN_SHELL_ATTACHERS = new Map<number, BuiltInShellAttacher>();

export const withBuiltInShellAttacher = <TPlugin>(
  plugin: TPlugin,
  capabilityBit: number,
  attacher: BuiltInShellAttacher
): TPlugin => {
  BUILT_IN_SHELL_ATTACHERS.set(capabilityBit, attacher);

  return plugin;
};

export const getBuiltInShellAttacher = (capabilityBit: number) =>
  BUILT_IN_SHELL_ATTACHERS.get(capabilityBit);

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
  shellCapabilityMask: number;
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
