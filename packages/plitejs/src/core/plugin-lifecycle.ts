import type {
  AnyEditor as Editor,
  PluginActivationContext,
  PluginCleanupContext,
  PluginDefinitionInput,
} from '../interfaces/editor';
import { detachMemoryGovernor } from '../telemetry/internal';
import { getEditorLifetime, setEditorLifetime } from './editor-lifetime';
import {
  getEditorRuntimeRoot,
  setEditorTxInterestBit,
  TX_INTEREST,
} from './editor-runtime';
import { createEditorSchema } from './editor-schema';
import { peekOwnerStore } from './owner-store';
import {
  assertSynchronousLifecycleResult,
  getInstalledRecordsInOrder,
  getPluginState,
  type PluginActivation,
  PluginPublicationError,
  type PluginRecord,
  reportPluginLifecycleError,
} from './plugin-definition';
import {
  getPluginTeardown,
  isPluginAcquiring,
  isPluginPublicationActive,
  runWithPluginPublicationGuard,
  setPluginAcquiring,
  setPluginTeardown,
} from './plugin-registry';
import { toPublicRoot } from './public-root';

export const deactivatePluginRecord = (
  record: PluginRecord,
  reason: PluginCleanupContext['reason']
) => {
  const { activation } = record;
  const errors: unknown[] = [];
  const cleanupContext = Object.freeze({
    reason,
  }) satisfies PluginCleanupContext;

  if (!activation?.active) return errors;

  activation.active = false;
  try {
    activation.abortController.abort(cleanupContext.reason);
  } catch (error) {
    errors.push(error);
  }

  errors.push(...releaseActivation(record, reason));
  for (const cleanup of activation.cleanups.toReversed()) {
    try {
      assertSynchronousLifecycleResult(
        // oxlint-disable-next-line typescript/no-confusing-void-expression -- Runtime plugins can violate their declared void contract with a Promise; this guard rejects that actual value.
        cleanup(cleanupContext),
        `Editor plugin "${record.descriptor.name}" cleanup`
      );
    } catch (error) {
      errors.push(error);
    }
  }
  record.activation = null;

  return errors;
};

const releaseActivation = (
  record: PluginRecord,
  reason: PluginCleanupContext['reason']
) => {
  const errors: unknown[] = [];
  const context: PluginCleanupContext = Object.freeze({ reason });

  for (
    let release = record.activation?.releases.pop();
    release;
    release = record.activation?.releases.pop()
  ) {
    try {
      assertSynchronousLifecycleResult(
        // oxlint-disable-next-line typescript/no-confusing-void-expression -- Runtime plugins can violate their declared void contract with a Promise; this guard rejects that actual value.
        release(context),
        `Editor plugin "${record.descriptor.name}" release`
      );
    } catch (error) {
      errors.push(error);
    }
  }

  return errors;
};

const releasePluginRecords = (
  records: readonly PluginRecord[],
  reason: PluginCleanupContext['reason']
) => {
  for (const record of records.toReversed()) {
    for (const cause of releaseActivation(record, reason)) {
      reportPluginLifecycleError(
        record.editor,
        record.descriptor.name,
        'cleanup',
        cause
      );
    }
  }
};

export const acquirePluginRecords = (
  editor: Editor,
  records: readonly PluginRecord[]
) => {
  const touched: PluginRecord[] = [];

  setPluginAcquiring(editor, true);
  try {
    for (const record of records) {
      const { activation } = record;

      if (!activation?.active || activation.releases.length > 0) continue;
      touched.push(record);
      try {
        for (const take of activation.takes) {
          const release = take();

          assertSynchronousLifecycleResult(
            release,
            `Editor plugin "${record.descriptor.name}" acquisition`
          );
          if (typeof release !== 'function') {
            throw new Error('Editor plugin acquisition must return a release.');
          }
          activation.releases.push(release);
        }
      } catch (error) {
        releasePluginRecords(touched, 'rollback');
        throw new PluginPublicationError(
          record.descriptor.name,
          error,
          [],
          'acquire'
        );
      }
    }
  } finally {
    setPluginAcquiring(editor, false);
  }
};

/** @internal */
export const isEditorClosingOrDestroyed = (editor: Editor): boolean =>
  getEditorLifetime(editor) === 'destroyed' ||
  getPluginTeardown(editor) !== null;

/** @internal */
export const markEditorDormant = (editor: Editor) => {
  if (
    getPluginState(editor).records.size > 0 ||
    getEditorLifetime(editor) !== 'live'
  ) {
    throw new Error('Only a new editor can be built dormant.');
  }
  setEditorLifetime(editor, 'dormant');
};

/** @internal */
export const markEditorBranch = (editor: Editor) => {
  if (
    getPluginState(editor).records.size > 0 ||
    getEditorLifetime(editor) !== 'live'
  ) {
    throw new Error('Only a new editor can be built as a branch.');
  }
  setEditorLifetime(editor, 'branch');
};

export const startEditor = (editor: Editor) => {
  const state = getPluginState(editor);

  if (getEditorLifetime(editor) !== 'dormant') return;

  runWithPluginPublicationGuard(editor, () => {
    acquirePluginRecords(editor, getInstalledRecordsInOrder(state));
  });
  setEditorLifetime(editor, 'live');
};

const runEditorTeardown = (editor: Editor, destroy: boolean) => {
  const state = getPluginState(editor);

  if (isPluginAcquiring(editor)) {
    throw new Error(
      destroy
        ? 'Cannot destroy an editor while acquiring plugin resources.'
        : 'Cannot release an editor while acquiring plugin resources.'
    );
  }
  if (isPluginPublicationActive(editor)) {
    throw new Error(
      destroy
        ? 'Cannot destroy an editor during plugin lifecycle publication.'
        : 'Cannot release an editor during plugin lifecycle publication.'
    );
  }
  if (getEditorLifetime(editor) === 'destroyed') return;
  const activeTeardown = getPluginTeardown(editor);

  if (activeTeardown) {
    if (destroy) activeTeardown.destroyRequested = true;
    return;
  }

  const teardown = { destroyRequested: destroy };

  setPluginTeardown(editor, teardown);
  try {
    setEditorLifetime(editor, 'released');
    releasePluginRecords(getInstalledRecordsInOrder(state), 'remove');

    const releasedStore = peekOwnerStore(editor);

    if (releasedStore?.timelineCleanups) {
      const cleanups = [...releasedStore.timelineCleanups];

      releasedStore.timelineCleanups.clear();
      for (const cleanup of cleanups) {
        cleanup();
      }
    }

    if (teardown.destroyRequested) {
      for (const record of getInstalledRecordsInOrder(state).toReversed()) {
        for (const cause of deactivatePluginRecord(record, 'remove')) {
          reportPluginLifecycleError(
            record.editor,
            record.descriptor.name,
            'cleanup',
            cause
          );
        }
      }
      setEditorLifetime(editor, 'destroyed');
      detachMemoryGovernor(editor);
      const ownerStore = peekOwnerStore(editor);

      if (ownerStore) {
        ownerStore.commits.observerQueue.length = 0;
        ownerStore.indexRuntime?.destroy();
        ownerStore.indexRuntime = undefined;
        ownerStore.speculativeRuntime?.destroy();
        ownerStore.speculativeRuntime = undefined;
        setEditorTxInterestBit(
          ownerStore.owner,
          TX_INTEREST.SPECULATIVE,
          false
        );
        if (ownerStore.timelineCleanups) {
          const cleanups = [...ownerStore.timelineCleanups];

          ownerStore.timelineCleanups.clear();
          for (const cleanup of cleanups) {
            cleanup();
          }
          ownerStore.timelineCleanups = undefined;
        }
      }
    }
  } finally {
    setPluginTeardown(editor, null);
  }
};

/** @internal */
export const releaseEditor = (editor: Editor) => {
  runEditorTeardown(editor, false);
};

/** @internal */
export const destroyEditor = (editor: Editor) => {
  runEditorTeardown(editor, true);
};

export const activatePluginRecord = <TEditor extends Editor>(
  editor: TEditor,
  record: PluginRecord
) => {
  if (record.activation) {
    throw new Error(
      `Editor plugin "${record.descriptor.name}" cannot activate twice.`
    );
  }

  const { definition, descriptor } = record;
  const runtimeFields = definition as PluginDefinitionInput<TEditor>;

  if (!runtimeFields.activate) return;

  const activation: PluginActivation = {
    abortController: new AbortController(),
    active: true,
    afterPublishCallbacks: [],
    beforePublishCallbacks: [],
    beforePublishCalled: false,
    cleanups: [],
    published: false,
    releases: [],
    takes: [],
  };
  record.activation = activation;
  let cachedSchema: ReturnType<typeof createEditorSchema> | undefined;
  const context = Object.freeze({
    editor,
    pluginName: descriptor.name,
    acquire(take) {
      if (!activation.active || activation.beforePublishCalled) {
        throw new Error(
          `Editor plugin "${descriptor.name}" can acquire only during activation.`
        );
      }
      if (typeof take !== 'function') {
        throw new Error('Editor plugin acquisition must be a function.');
      }

      activation.takes.push(take);
    },
    onCleanup(cleanup) {
      if (!activation.active) {
        throw new Error(
          `Editor plugin "${descriptor.name}" cannot register cleanup after deactivation.`
        );
      }
      if (typeof cleanup !== 'function') {
        throw new Error('Editor plugin cleanup must be a function.');
      }

      activation.cleanups.push(cleanup);
    },
    beforePublish(callback) {
      if (!activation.active || activation.beforePublishCalled) {
        throw new Error(
          `Editor plugin "${descriptor.name}" cannot register before-publish work after preparation.`
        );
      }
      if (typeof callback !== 'function') {
        throw new Error(
          'Editor plugin before-publish callback must be a function.'
        );
      }

      activation.beforePublishCallbacks.push(callback);
    },
    afterPublish(callback) {
      if (!activation.active || activation.published) {
        throw new Error(
          `Editor plugin "${descriptor.name}" cannot register after-publish work after publication.`
        );
      }
      if (typeof callback !== 'function') {
        throw new Error(
          'Editor plugin after-publish callback must be a function.'
        );
      }

      activation.afterPublishCallbacks.push(callback);
    },
    root: toPublicRoot(getEditorRuntimeRoot(editor)),
    get schema() {
      return (cachedSchema ??= createEditorSchema(() => editor));
    },
    signal: activation.abortController.signal,
  } satisfies PluginActivationContext & Readonly<{ editor: TEditor }>);

  try {
    const activationResult: unknown = runtimeFields.activate
      ? Reflect.apply(runtimeFields.activate, runtimeFields, [context])
      : undefined;

    assertSynchronousLifecycleResult(
      activationResult,
      `Editor plugin "${descriptor.name}" activation`
    );
  } catch (error) {
    const cleanupErrors = deactivatePluginRecord(record, 'rollback');

    throw new PluginPublicationError(descriptor.name, error, cleanupErrors);
  }
};

export const runPluginAfterPublish = (editor: Editor, record: PluginRecord) => {
  const { activation } = record;

  if (!activation?.active || activation.published) return;
  activation.published = true;

  for (const callback of activation.afterPublishCallbacks) {
    if (isEditorClosingOrDestroyed(editor)) {
      break;
    }
    try {
      assertSynchronousLifecycleResult(
        // oxlint-disable-next-line typescript/no-confusing-void-expression -- Runtime plugins can violate their declared void contract with a Promise; this guard rejects that actual value.
        callback(),
        `Editor plugin "${record.descriptor.name}" after-publish callback`
      );
    } catch (error) {
      reportPluginLifecycleError(
        editor,
        record.descriptor.name,
        'afterPublish',
        error
      );
    }
  }
  activation.afterPublishCallbacks = [];
};
