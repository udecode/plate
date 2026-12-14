import { createEditorView as createCoreEditorView } from '../editor-runtime-view';
import type {
  AnyEditor,
  EditorViewOptions,
  PluginInput,
  Value,
} from '../interfaces/editor';
import {
  type EditorKernel,
  getEditorKernel,
  registerCoreHydrator,
  registerKernelChangeBuilder,
  registerKernelChangeSerializer,
  registerKernelPluginInstaller,
} from '../kernel/editor-kernel';
import { documentChangeBetween } from './change/document-change';
import { hydrateCoreCapabilitiesOntoEditor } from './create-core-editor';
import { getEditorRuntimeOwner } from './editor-runtime';
import {
  createPluginCompartment,
  type definePluginCompartment as defineCorePluginCompartment,
} from './plugin-compartment';
import {
  defineEditorSchema as defineCoreEditorSchema,
  definePlugin as defineCorePlugin,
  registerAuthoredPlugin as registerCoreAuthoredPlugin,
} from './plugin-definition';
import { withPluginPortalCandidates as withCorePluginPortalCandidates } from './plugin-portals';
import { extendEditor } from './plugin-publication';

/** @internal */
export const withPluginPortalCandidates: typeof withCorePluginPortalCandidates =
  (<T>(editor: AnyEditor, entries: readonly unknown[], run: () => T): T => {
    const owner = getEditorRuntimeOwner(editor);
    const kernel = getEditorKernel(owner);

    if (kernel && !kernel.coreHydrated) {
      hydrateCoreCapabilitiesOntoEditor(owner, kernel);
    }

    return (
      withCorePluginPortalCandidates as (
        e: AnyEditor,
        c: readonly unknown[],
        fn: () => T
      ) => T
    )(editor, entries, run);
  }) as typeof withCorePluginPortalCandidates;

/** Create a scoped editor view backed by the source editor's live runtime. */
export const createEditorView: typeof createCoreEditorView = (<
  V extends Value,
  TPlugins extends readonly unknown[],
>(
  sourceEditor: AnyEditor<V, TPlugins>,
  options?: EditorViewOptions
) => {
  const owner = getEditorRuntimeOwner(sourceEditor);
  const kernel = getEditorKernel(owner);

  if (kernel && !kernel.coreHydrated) {
    hydrateCoreCapabilitiesOntoEditor(owner, kernel);
  }

  return (
    createCoreEditorView as (
      source: AnyEditor<V, TPlugins>,
      opts?: EditorViewOptions
    ) => unknown
  )(sourceEditor, options);
}) as unknown as typeof createCoreEditorView;

const installCorePluginOnKernel = (
  editor: AnyEditor,
  kernel: EditorKernel,
  descriptor?: unknown
) => {
  if (!kernel.coreHydrated) {
    const wasBooting = kernel.bootingPlugins;

    hydrateCoreCapabilitiesOntoEditor(editor, kernel);

    if (wasBooting) return undefined;
  }

  return extendEditor(editor, descriptor as PluginInput);
};

const attachCorePluginInstaller = <T extends object>(descriptor: T): T => {
  registerCoreHydrator(hydrateCoreCapabilitiesOntoEditor);
  registerKernelChangeBuilder((before, after) =>
    documentChangeBetween(before, after)
  );
  registerKernelChangeSerializer((before, after) =>
    documentChangeBetween(before, after).toJSON()
  );
  registerKernelPluginInstaller(descriptor, installCorePluginOnKernel, true);

  return descriptor;
};

/** Define one nominal editor plugin with unified kernel capability hydration. */
export const definePlugin: typeof defineCorePlugin = ((
  name: string,
  definition: unknown
) =>
  attachCorePluginInstaller(
    (defineCorePlugin as (n: string, d: unknown) => object)(name, definition)
  )) as typeof defineCorePlugin;

/** Define one complete schema as a nominal editor plugin with unified kernel hydration. */
export const defineEditorSchema: typeof defineCoreEditorSchema = ((
  name: string,
  definition: unknown
) =>
  attachCorePluginInstaller(
    (defineCoreEditorSchema as (n: string, d: unknown) => object)(
      name,
      definition
    )
  )) as typeof defineCoreEditorSchema;

/** Define one reconfigurable plugin compartment with unified kernel hydration. */
export const definePluginCompartment: typeof defineCorePluginCompartment = ((
  key: string
) =>
  createPluginCompartment(
    key,
    attachCorePluginInstaller
  )) as typeof defineCorePluginCompartment;

/** Register one authored plugin handle with unified kernel hydration. */
export const registerAuthoredPlugin: typeof registerCoreAuthoredPlugin = ((
  handle: object,
  definition: unknown
) =>
  attachCorePluginInstaller(
    (registerCoreAuthoredPlugin as (h: object, d: unknown) => object)(
      handle,
      definition
    )
  )) as typeof registerCoreAuthoredPlugin;
