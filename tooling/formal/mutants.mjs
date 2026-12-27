// Real-code calibration mutants targeting Plate's native React layer (F-01..F-07).
// Applied strictly in memory via Bun.build onLoad during `--calibrate` so
// packages/platejs/** on disk is never modified.

export const MUTANTS = [
  {
    description:
      'Revert VIEW_REVIVERS retired-view guard so reviveEditorView() leaves Activity-hidden views permanently readOnly.',
    expectedFailure: 'F-01',
    find: 'if ((!destroyed && !retired) || parentDead()) return false;',
    id: 'M-F01',
    replace: 'if (!destroyed || parentDead()) return false;',
    targetRelPath: 'packages/platejs/src/core/scope.ts',
  },
  {
    description:
      'Revert PlateSurface effectiveRo store subscriber from subViewState back to NOOP_SUB.',
    expectedFailure: 'F-02',
    find: 'const effectiveRo = useSyncExternalStore(subViewState, roSnap, roSnap);',
    id: 'M-F02',
    replace:
      'const effectiveRo = useSyncExternalStore(NOOP_SUB, roSnap, roSnap);',
    targetRelPath: 'packages/platejs/src/react/plate-view.tsx',
  },
  {
    description:
      'Re-introduce AX_W8 F-03 StrictMode SSR bug: clear hk on first attach and wipe SSR DOM in finalize().',
    expectedFailure: 'F-03',
    find: `      if (hk?.size) {
        for (const h of el.querySelectorAll('[data-editor-node-key]')) {
          const k = hk.get(h.getAttribute('data-editor-node-key') ?? '');
          if (k !== undefined) h.setAttribute('data-editor-node-key', k);
        }
      }`,
    id: 'M-F03',
    replace: `      if (hk?.size) {
        for (const h of el.querySelectorAll('[data-editor-node-key]')) {
          const k = hk.get(h.getAttribute('data-editor-node-key') ?? '');
          if (k !== undefined) h.setAttribute('data-editor-node-key', k);
        }
        hk.clear();
      }`,
    secondFind: `        const finalize = () => {
          unregisterRoot?.();
          handle.destroy();`,
    secondReplace: `        const finalize = () => {
          unregisterRoot?.();
          handle.destroy();
          el.replaceChildren();`,
    targetRelPath: 'packages/platejs/src/react/plate-view.tsx',
  },
  {
    description:
      'Revert ReactMarkPortals getServerSnapshot from static EMPTY_MARK_SNAPSHOT back to DOM-querying fallbackSnapshot.',
    expectedFailure: 'F-04',
    find: `  const { hosts } = useSyncExternalStore(
    markHostStore ? markHostStore.subscribe : fallbackSubscribe,
    markHostStore
      ? markHostStore.getSnapshot
      : (fallbackSnapshot ?? GET_SERVER_MARK_SNAPSHOT),
    GET_SERVER_MARK_SNAPSHOT
  );`,
    id: 'M-F04',
    replace: `  const { hosts } = useSyncExternalStore(
    markHostStore ? markHostStore.subscribe : fallbackSubscribe,
    markHostStore
      ? markHostStore.getSnapshot
      : (fallbackSnapshot ?? GET_SERVER_MARK_SNAPSHOT),
    markHostStore
      ? markHostStore.getSnapshot
      : (fallbackSnapshot ?? GET_SERVER_MARK_SNAPSHOT)
  );`,
    targetRelPath: 'packages/platejs/src/react/marks.tsx',
  },
  {
    description:
      'Revert usePluginState inline selector equality gate to require selector identity before isEqual().',
    expectedFailure: 'F-05',
    find: 'if (has && key === plugin.state && isEqual(val, next)) {',
    id: 'M-F05',
    replace:
      'if (has && key === plugin.state && sel === (selector ?? null) && isEqual(val, next)) {',
    targetRelPath: 'packages/platejs/src/react/context.tsx',
  },
  {
    description:
      'Remove draggingActive pin guard from ProgressiveHydrationController.canPark().',
    expectedFailure: 'F-06',
    find: 'if (isComposing() || draggingActive) return false;',
    id: 'M-F06a',
    replace: 'if (isComposing()) return false;',
    targetRelPath: 'packages/platejs/src/react/node-view.tsx',
  },
  {
    description:
      'Remove heightLockedKeys hysteresis guard from ProgressiveHydrationController.canPark().',
    expectedFailure: 'F-06',
    find: '    if (heightLockedKeys.has(key)) return false;\n',
    id: 'M-F06b',
    replace: '',
    targetRelPath: 'packages/platejs/src/react/node-view.tsx',
  },
  {
    description:
      'Return uncached fresh array copy from useLiveNodePath getServerSnapshot instead of serverFallbackRef.current.',
    expectedFailure: 'F-07',
    find: '() => serverFallbackRef.current',
    id: 'M-F07',
    replace: '() => (fallbackPath ?? DEFAULT_NODE_PATH).slice()',
    targetRelPath: 'packages/platejs/src/react/widget-subscriptions.ts',
  },
];

export function applyMutantSource(originalSource, mutant) {
  const count1 = originalSource.split(mutant.find).length - 1;
  if (count1 !== 1) {
    throw new Error(
      `Mutant ${mutant.id} find snippet matched ${count1} times in ${mutant.targetRelPath} (expected exactly 1).`
    );
  }
  let mutated = originalSource.replace(mutant.find, mutant.replace);
  if (mutant.secondFind) {
    const count2 = mutated.split(mutant.secondFind).length - 1;
    if (count2 !== 1) {
      throw new Error(
        `Mutant ${mutant.id} secondFind snippet matched ${count2} times in ${mutant.targetRelPath} (expected exactly 1).`
      );
    }
    mutated = mutated.replace(mutant.secondFind, mutant.secondReplace);
  }
  return mutated;
}
