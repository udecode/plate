import type { AnyEditor as EditorType, Plugin } from '../../interfaces';
import {
  DOM_PLUGIN_OPTIONS,
  type EditorKernel,
  ensureEditorKernel,
  KERNEL_PLUGIN_INSTALL,
  KERNEL_PLUGIN_META,
  type KernelPluginMeta,
} from '../../kernel/editor-kernel';
import type { DOMApi, DOMClipboardApi } from './dom-editor';
import {
  getFullDOMDefinitionFactory,
  installLeanDOMOnKernel,
} from './dom-kernel';

export interface DOMEditorOptions {
  /**
   * Bare `DataTransfer` subtype for Plite's internal fragment payload.
   *
   * Plite writes and reads `application/${clipboardFormatKey}`.
   */
  clipboardFormatKey?: string;
}

export type DOMPluginTypes = {
  api: {
    dom: DOMApi & { clipboard: DOMClipboardApi };
  };
};

type DOMPluginDefinition = {
  activate: true;
  api: DOMPluginTypes['api']['dom'];
  name: 'dom';
  on: true;
};

/** Editor plugin installed by `dom()`. */
export type DOMPlugin = Plugin<DOMPluginDefinition>;

let defaultDomPlugin: DOMPlugin | null = null;

/**
 * Install lightweight kernel DOM hooks (focus, selection, node lookup, and
 * plain-text clipboard). Heavy drag, coverage, geometry, and rich clipboard
 * capabilities attach on demand via `domDrag()`, `domCoverage()`,
 * `domGeometry()`, `domClipboard()`, or full DOM runtimes.
 */
export function dom(options: DOMEditorOptions = {}): DOMPlugin {
  if (options.clipboardFormatKey === undefined) {
    defaultDomPlugin ??= createDomPlugin({});

    return defaultDomPlugin;
  }

  return createDomPlugin(options);
}

function createDomPlugin(options: DOMEditorOptions): DOMPlugin {
  const frozenOptions = Object.freeze({ ...options });
  const installedApis = new WeakMap<
    EditorType,
    Readonly<{
      api: DOMApi & { clipboard: DOMClipboardApi };
      cleanup: () => void;
    }>
  >();
  const ensureInstalled = (editor: EditorType, kernel: EditorKernel) => {
    const existing = installedApis.get(editor);

    if (existing) return existing;
    const created = installLeanDOMOnKernel(editor, kernel, frozenOptions);

    installedApis.set(editor, created);

    return created;
  };
  const install = (editor: EditorType, kernel: EditorKernel) => {
    const entry = ensureInstalled(editor, kernel);

    return () => {
      installedApis.delete(editor);
      entry.cleanup();
    };
  };
  let cachedFullDef: {
    activate?: (context: any) => void;
    api?: (context: any) => any;
    commands?: (context: any) => any;
    on?: {
      commit?: (context: any) => void;
      transactionChange?: (context: any) => void;
    };
  } | null = null;
  const resolveFullDef = () => {
    if (cachedFullDef) return cachedFullDef;
    const factory = getFullDOMDefinitionFactory();

    if (!factory) return null;
    cachedFullDef = factory(options) as typeof cachedFullDef;

    return cachedFullDef;
  };
  const activate = (context: {
    editor: EditorType;
    onCleanup: (fn: (info?: any) => void) => void;
  }) => {
    const full = resolveFullDef();

    if (full?.activate) {
      full.activate(context);
      return;
    }
    const cleanup = install(context.editor, ensureEditorKernel(context.editor));

    context.onCleanup(cleanup);
  };
  const api = (context: { editor: EditorType }) => {
    const full = resolveFullDef();

    if (full?.api) {
      return full.api(context);
    }

    return ensureInstalled(context.editor, ensureEditorKernel(context.editor))
      .api;
  };
  const commands = (context: unknown) => {
    const full = resolveFullDef();

    return full?.commands ? full.commands(context) : [];
  };
  const on = Object.freeze({
    commit(context: unknown) {
      resolveFullDef()?.on?.commit?.(context);
    },
    transactionChange(context: unknown) {
      resolveFullDef()?.on?.transactionChange?.(context);
    },
  });
  const meta: KernelPluginMeta = Object.freeze({
    apiKey: 'dom',
    createCoreDefinition: () => ({
      activate,
      api,
      commands,
      name: 'dom' as const,
      on,
    }),
    install,
    name: 'dom',
    options: frozenOptions,
  });

  const plugin = Object.freeze({
    [DOM_PLUGIN_OPTIONS]: frozenOptions,
    [KERNEL_PLUGIN_INSTALL]: install,
    [KERNEL_PLUGIN_META]: meta,
    activate,
    api,
    commands,
    name: 'dom' as const,
    on,
  });

  return plugin as unknown as DOMPlugin;
}
