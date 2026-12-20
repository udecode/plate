import { chunkedFromArray, createChunkedDocValue } from './chunk-list';
import { cloneDocument, cloneRecords, cloneValue } from './clone';
import {
  AUTHORED_CAPABILITY_ID,
  clearBranchSourceMeta,
  EDITOR_INTERNALS,
  setBranchSourceMeta,
} from './commit-pipeline';
import { createEditor, setEditorReadOnly } from './editor';
import type {
  CoreEditorViewScope,
  Editor,
  EditorAdmissionCheck,
} from './editor-types';
import {
  type AnyPlugin,
  createKit,
  type CreateKitOptions,
  createStateStore,
} from './plugins';
import { HOOK_BEFORE_COMMIT, HOOK_PROJECT_READ } from './ports';
import { validateRecordSets } from './schema';
import { createDocumentSession, type InternalSession } from './session';
import type { DocumentValue } from './types';

let branchCounter = 0;

/** Creates an isolated, independent branch editor preserving state/guards without double-projection or activate() side effects. */
export function createCoreBranch(
  editorOrId: Editor | string,
  valueOrOptions?: DocumentValue | Record<string, unknown>,
  defaultSurfaces?: CreateKitOptions['surfaces']
): Editor & {
  readonly destroy: () => void;
  readonly id: string;
  readonly value: DocumentValue;
} {
  branchCounter += 1;
  let destroyed = false;
  let id: string;
  let branchEditor: Editor;

  if (typeof editorOrId === 'string') {
    id = editorOrId;
    const raw = valueOrOptions as DocumentValue | undefined;
    const isExplicitEmpty =
      !raw?.children ||
      (Array.isArray(raw.children) && raw.children.length === 0);
    const initialVal: DocumentValue = raw?.children
      ? cloneDocument(raw)
      : { children: [] };
    const branchSession = createDocumentSession(initialVal, {
      id: `${id}_session`,
    }) as InternalSession;
    if (isExplicitEmpty) {
      branchSession.valueRef = createChunkedDocValue(
        chunkedFromArray([]),
        initialVal.roots ? cloneValue(initialVal.roots) : undefined,
        initialVal.records ? cloneRecords(initialVal.records) : undefined,
        initialVal.meta ? cloneValue(initialVal.meta) : undefined
      );
    }
    branchEditor = createEditor(
      createKit([], { surfaces: defaultSurfaces }),
      branchSession,
      { id }
    );
  } else {
    const opts =
      valueOrOptions &&
      typeof valueOrOptions === 'object' &&
      !Array.isArray(valueOrOptions)
        ? (valueOrOptions as Record<string, unknown>)
        : undefined;
    id =
      typeof opts?.id === 'string' && opts.id.length > 0
        ? opts.id
        : `branch_${editorOrId.id}_${branchCounter}`;
    const userId =
      typeof opts?.userId === 'string' ? opts.userId : editorOrId.userId;

    const srcControls = EDITOR_INTERNALS.get(editorOrId);
    const srcScopeChain = srcControls?.getViewScopeChain?.() ?? [];
    const srcLenses = srcScopeChain
      .map((s) => s.lens)
      .filter((l): l is NonNullable<CoreEditorViewScope['lens']> => Boolean(l));
    const isProjectedView = Boolean(
      srcControls?.isView &&
      srcScopeChain.some((s) => Boolean(s.lens || s.projectionMode))
    );
    const rawSession = srcControls?.getRawSession();
    const explicit =
      opts && Array.isArray(opts.children)
        ? (opts as unknown as DocumentValue)
        : undefined;

    if (explicit) {
      validateRecordSets(
        explicit.records,
        editorOrId.kit.schema.validateRecord
      );
    }
    const initialVal: DocumentValue = explicit
      ? cloneDocument(explicit)
      : isProjectedView
        ? cloneDocument(editorOrId.read.value())
        : cloneDocument(
            rawSession ? rawSession.valueRef : editorOrId.read.value()
          );

    const branchKitPlugins: AnyPlugin[] = [];
    const strippedBeforeCommitGuards: EditorAdmissionCheck[] = [];
    for (const entry of editorOrId.kit.pluginsOrdered) {
      if (entry.handle.key === 'sync') {
        continue;
      }
      if (isProjectedView && entry.handle.spec.capabilities) {
        const caps =
          typeof entry.handle.spec.capabilities === 'function'
            ? entry.handle.spec.capabilities(entry.options)
            : entry.handle.spec.capabilities;
        if (caps.some((c) => (c.hookMask & HOOK_PROJECT_READ) !== 0)) {
          const isAuthored = caps.some((c) => c.id === AUTHORED_CAPABILITY_ID);
          if (!isAuthored && rawSession) {
            for (const c of caps) {
              if ((c.hookMask & HOOK_BEFORE_COMMIT) !== 0) {
                const guard = rawSession.capabilityInstances.get(
                  c.id
                )?.beforeCommit;
                if (guard) strippedBeforeCommitGuards.push(guard);
              }
            }
          }
          continue;
        }
      }
      const clonedOpts = cloneValue(entry.options);
      branchKitPlugins.push(
        entry.source ??
          (Object.keys(clonedOpts).length > 0
            ? entry.handle.configure(clonedOpts)
            : entry.handle)
      );
    }

    const branchSession = createDocumentSession(initialVal, {
      id: `${id}_session`,
    }) as InternalSession;
    if (
      Array.isArray(initialVal.children) &&
      initialVal.children.length === 0
    ) {
      branchSession.valueRef = createChunkedDocValue(
        chunkedFromArray([]),
        initialVal.roots ? cloneValue(initialVal.roots) : undefined,
        initialVal.records ? cloneRecords(initialVal.records) : undefined,
        initialVal.meta ? cloneValue(initialVal.meta) : undefined
      );
    }
    if (rawSession) {
      branchSession.docVersion = rawSession.docVersion;
      branchSession.version = rawSession.version;
      branchSession.selection = isProjectedView
        ? cloneValue(editorOrId.read.selection())
        : cloneValue(rawSession.selection);
      branchSession.storedMarks = cloneValue(rawSession.storedMarks);
      for (const [field, val] of rawSession.stateFields) {
        branchSession.stateFields.set(field, cloneValue(val));
      }
      for (const [lineage, store] of rawSession.pluginStates) {
        branchSession.pluginStates.set(
          lineage,
          createStateStore(cloneValue(store.snapshot()) as object)
        );
      }
      for (const [lineage, store] of rawSession.pluginViewStores) {
        branchSession.pluginViewStores.set(
          lineage,
          createStateStore(
            cloneValue(store.snapshot()) as Record<string, unknown>
          )
        );
      }
    }

    branchEditor = createEditor(
      createKit(branchKitPlugins, {
        surfaces: editorOrId.kit.surfaces.defaults,
      }),
      branchSession,
      {
        clonePluginOptions: true,
        id,
        skipPluginActivation: true,
        ...(userId ? { userId } : {}),
      }
    );
    if (!explicit && rawSession) {
      setBranchSourceMeta(branchEditor, {
        isProjectedView,
        sourceSessionId: rawSession.id,
      });
    }

    const branchControls = EDITOR_INTERNALS.get(branchEditor);
    const rootControls = EDITOR_INTERNALS.get(
      srcControls?.parentEditor ?? editorOrId
    );
    if (branchControls) {
      if (rootControls) {
        for (const check of rootControls.admissionChecks) {
          branchControls.admissionChecks.add(check);
        }
      }
      if (srcControls && srcControls !== rootControls) {
        for (const check of srcControls.admissionChecks) {
          branchControls.admissionChecks.add(check);
        }
      }
      for (const guard of strippedBeforeCommitGuards) {
        branchControls.admissionChecks.add(guard);
      }
      for (const lens of srcLenses) {
        branchControls.admissionChecks.add((draft) => lens.checkWrite(draft));
      }
    }
    if (
      editorOrId.read.readOnly() ||
      srcLenses.some((l) => l.readOnly) ||
      opts?.readOnly === true
    ) {
      setEditorReadOnly(branchEditor, true);
    }
  }

  const baseDestroy = branchEditor.destroy;
  return Object.defineProperties(
    branchEditor as unknown as Record<string, unknown>,
    {
      destroy: {
        configurable: true,
        enumerable: true,
        value: () => {
          if (destroyed) return;
          destroyed = true;
          clearBranchSourceMeta(branchEditor);
          baseDestroy();
        },
        writable: true,
      },
      id: { configurable: true, enumerable: true, value: id, writable: false },
      value: {
        configurable: true,
        enumerable: true,
        get: (): DocumentValue =>
          destroyed
            ? { children: [] }
            : (branchEditor.read.value() as DocumentValue),
      },
    }
  ) as unknown as Editor & {
    readonly destroy: () => void;
    readonly id: string;
    readonly value: DocumentValue;
  };
}
