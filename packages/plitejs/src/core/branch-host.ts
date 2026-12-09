import type { EditorBranch, EditorBranchControls } from '../interfaces/branch';
import type {
  AnyEditor as Editor,
  EditorDocumentValue,
  PersistedSelection,
  PluginInput,
  PluginReference,
  ValueOf,
} from '../interfaces/editor';
import {
  type EditorRuntimeCarrier,
  getEditorRuntimeOwner,
} from './editor-runtime';
import { getOwnerStore } from './owner-store';
import { getPluginCompartmentOwner } from './plugin-compartment';
import { getCompiledEditorSchema, getPluginRegistry } from './plugin-registry';
import { MAIN_ROOT_KEY } from './public-root';
import { internedUniquePropertiesOf } from './schema-compiler';

type EditorBranchFactoryInput = Readonly<{
  id?: string;
  initialSelection?: PersistedSelection;
  initialValue: EditorDocumentValue;
  sourceOwner: Editor;
  trustedSharedSource?: Editor;
}>;

export type EditorBranchFactory = (input: EditorBranchFactoryInput) => Editor;

const BRANCH_MARKERS = new WeakSet<object>();
const CUSTOM_BRANCH_FACTORIES = new WeakMap<Editor, EditorBranchFactory>();
const BRANCH_TRUSTED_SOURCES = new WeakMap<Editor, Editor>();

/** @internal */
export const markBranchObject = (branch: object): void => {
  BRANCH_MARKERS.add(branch);
};

/** Runtime type guard identifying a document branch created via `createBranch(editor)`. */
export function isEditorBranch<TEditor extends EditorRuntimeCarrier>(
  value: TEditor
): value is TEditor & EditorBranchControls<ValueOf<TEditor>>;
export function isEditorBranch(value: unknown): value is EditorBranch;
export function isEditorBranch(value: unknown): boolean {
  return (
    typeof value === 'object' && value !== null && BRANCH_MARKERS.has(value)
  );
}

/**
 * Register a first-party branch editor factory (used by `platejs` to clone
 * compiled Plate plugins, `userId`, and `PLUGIN_STORES`).
 *
 * @internal
 */
export const registerEditorBranchFactory = (
  editor: EditorRuntimeCarrier,
  factory: EditorBranchFactory
): void => {
  CUSTOM_BRANCH_FACTORIES.set(getEditorRuntimeOwner(editor), factory);
};

/** @internal */
export const getCustomBranchFactory = (
  owner: Editor
): EditorBranchFactory | undefined => CUSTOM_BRANCH_FACTORIES.get(owner);

/** @internal */
export const getBranchTrustedSource = (editor: Editor): Editor | undefined =>
  BRANCH_TRUSTED_SOURCES.get(getEditorRuntimeOwner(editor));

/**
 * Share the immutable persistent tree and record stores from `source` into `target`
 * when `target` was freshly created from `source`'s current document snapshot.
 *
 * @internal
 */
export const shareBranchDocumentStore = (
  source: EditorRuntimeCarrier,
  target: EditorRuntimeCarrier,
  targetCompiledSchema?: ReturnType<typeof getCompiledEditorSchema>
): void => {
  const sourceOwner = getEditorRuntimeOwner(source);
  const targetOwner = getEditorRuntimeOwner(target);
  const sourceStore = getOwnerStore(sourceOwner);
  const targetStore = getOwnerStore(targetOwner);

  BRANCH_TRUSTED_SOURCES.set(targetOwner, sourceOwner);
  if (sourceStore.roots) targetStore.roots = sourceStore.roots;
  if (sourceStore.children) targetStore.children = sourceStore.children;
  targetStore.currentChildrenRoot = MAIN_ROOT_KEY;
  targetStore.records = sourceStore.records;
  targetStore.documentState = sourceStore.documentState
    ? { ...sourceStore.documentState }
    : undefined;
  const resolvedSchema =
    targetCompiledSchema ?? getCompiledEditorSchema(targetOwner);
  if (
    sourceStore.rootDirectory &&
    sourceStore.rootDirectory.uniqueProperties ===
      internedUniquePropertiesOf(resolvedSchema)
  ) {
    targetStore.rootDirectory = sourceStore.rootDirectory;
  } else {
    targetStore.rootDirectory = undefined;
  }
  targetStore.snapshotCache.clear();
};

/** @internal */
export const resolveLiveBranchPlugins = (
  parentOwner: Editor,
  inputs: readonly PluginInput[] | undefined
): readonly PluginInput[] | undefined => {
  if (!inputs || inputs.length === 0) return inputs;

  const liveCompartments = new Map<object, PluginReference>();

  for (const record of getPluginRegistry(parentOwner).plugins.values()) {
    const owner = getPluginCompartmentOwner(record.descriptor);

    if (owner) liveCompartments.set(owner, record.descriptor);
  }

  if (liveCompartments.size === 0) return inputs;

  const rewrite = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(rewrite);
    if (item && typeof item === 'object') {
      const owner = getPluginCompartmentOwner(item as PluginReference);

      if (owner && liveCompartments.has(owner)) {
        return liveCompartments.get(owner);
      }
    }

    return item;
  };

  return inputs.map((item) => rewrite(item) as PluginInput);
};

/**
 * Read runtime plugin inputs registered on `source` via `editor.install(...)`,
 * with live `PluginCompartment` descriptors resolved.
 *
 * @internal
 */
export const getBranchDynamicPluginInputs = (
  source: EditorRuntimeCarrier
): readonly PluginInput[] => {
  const owner = getEditorRuntimeOwner(source);

  return (
    resolveLiveBranchPlugins(owner, getOwnerStore(owner).branchPluginInputs) ??
    []
  );
};
