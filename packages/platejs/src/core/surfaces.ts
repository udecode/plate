import type { ProjectedTxWrapper } from './commit-pipeline';
import type {
  createEditorApi,
  createEditorUpdate,
  createRootScope,
} from './editor-api';
import type { createEditorRead } from './editor-read';
import type { CompiledPluginEntry } from './plugins';
import type { Transaction } from './tx-types';
import type { insertTextRaw } from './verbs/text';

export interface EditorSurface {
  readonly blocksInsert?: typeof import('./verbs/blocks').blocksInsert;
  readonly breakInsert?: typeof import('./verbs/break').breakInsert;
  readonly buildCommitSummary?: typeof import('./editor-update').buildCommitSummary;
  readonly canCommand: typeof import('./editor-plugins').canCommand;
  readonly collectDirtyStateKeys?: typeof import('./editor-update').collectDirtyStateKeys;
  readonly createCompartment: (
    key: string,
    input: ReadonlyArray<import('./plugins').AnyPlugin>
  ) => import('./plugins').AnyPlugin;
  readonly createEditorApi: typeof createEditorApi;
  readonly createEditorRead: typeof createEditorRead;
  readonly createEditorUpdate: typeof createEditorUpdate;
  readonly createRootScope: typeof createRootScope;
  readonly getClipboard?: (
    rt: import('./commit-pipeline').EditorSurfaceRuntime
  ) => import('./clipboard').SurfaceClipboardOps;
  readonly InsertBreak?: typeof import('./commands').InsertBreak;
  readonly InsertText?: typeof import('./commands').InsertText;
  readonly insertText: typeof insertTextRaw;
  readonly nodesBlock?: typeof import('./queries/nodes').nodesBlock;
  readonly nodesBlocks?: typeof import('./queries/nodes').nodesBlocks;
  readonly nodesRemove?: typeof import('./verbs/remove').nodesRemove;
  readonly normalizeInitialRecords?: typeof import('./editor-update').normalizeInitialRecords;
  readonly reconfigurePlugins: typeof import('./editor-plugins').reconfigurePlugins;
  readonly resolveCommitTags?: typeof import('./editor-update').resolveCommitTags;
  readonly settleSetRootSelection?: typeof import('./verbs/selection').settleSetRootSelection;
  readonly sliceReplace?: typeof import('./verbs/slice').sliceReplace;
  readonly textDelete?: typeof import('./verbs/delete').textDelete;
  readonly textDeleteBackward?: typeof import('./verbs/delete').textDeleteBackward;
  readonly textDeleteForward?: typeof import('./verbs/delete').textDeleteForward;
  readonly textInsert?: typeof import('./verbs/text').textInsert;
  readonly validateCommitSchemaSteps?: typeof import('./editor-update').validateCommitSchemaSteps;
}

export interface TxExtension {
  readonly name: string;
  readonly create: (tx: Transaction) => unknown;
}

export type Surface = TxExtension | EditorSurface;

/** Supplies the framework's read, command and root factories to a compiled kit. */
export function defineSurface(surface: EditorSurface): EditorSurface {
  return surface;
}

/** Binds a domain to a transaction only when that domain is first used. */
export function defineTxExtension<K extends keyof Transaction>(
  name: K,
  create: (tx: Transaction) => Transaction[K]
): TxExtension {
  return { name, create };
}

export const TX_BAG_FACTORIES =
  /*#__PURE__*/
  new WeakMap<object, ReadonlyMap<string, (tx: Transaction) => unknown>>();

export function linkSurfaces(
  defaults: readonly Surface[] | undefined,
  plugins: readonly CompiledPluginEntry[],
  capabilities: ReadonlyArray<import('./ports').CapabilitySlot>
) {
  // Plugin shortcuts are inherited so only explicit extensions can replace
  // a primitive when the transaction installs its own properties.
  const shortcuts = {};
  const tx: object = Object.create(shortcuts);
  const factories = new Map<string, (tx: Transaction) => unknown>();
  let editor: EditorSurface | undefined;
  let project: ProjectedTxWrapper | undefined;
  const sources = [
    { surfaces: defaults, projectTransaction: undefined },
    ...plugins.map((entry) => entry.handle.spec),
    ...capabilities,
  ];
  for (const source of sources) {
    project = source.projectTransaction ?? project;
    for (const item of source.surfaces ?? []) {
      if (!('name' in item)) {
        editor = item;
        continue;
      }
      factories.set(item.name, item.create);
      const bind = (target: Transaction, value: unknown) => {
        Object.defineProperty(target, item.name, {
          value,
          writable: true,
          enumerable: true,
          configurable: true,
        });
        return value;
      };
      Object.defineProperty(tx, item.name, {
        configurable: true,
        get(this: Transaction) {
          return bind(this, item.create(this));
        },
        set(this: Transaction, value: unknown) {
          bind(this, value);
        },
      });
    }
  }
  for (const { key, handle } of plugins) {
    if (key in tx || key === 'then' || key === 'toJSON') continue;
    Object.defineProperty(shortcuts, key, {
      get(this: Transaction) {
        return this.plugin(handle);
      },
    });
  }
  TX_BAG_FACTORIES.set(tx, factories);
  return { tx, editor, project, defaults };
}
