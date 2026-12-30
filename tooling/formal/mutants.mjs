// Real-code calibration mutants targeting Plate's native React layer (F-01..F-07).
// Applied strictly in memory via Bun.build onLoad during `--calibrate` so
// packages/platejs/** on disk is never modified.

export const MUTANTS = [
  {
    description:
      'Skip PlateView unmount cleanup in useLayoutEffect so Activity hide and StrictMode double-mount leak mounted views.',
    expectedFailure: 'F-01',
    find: '    if (host.current) start(host.current);\n    return () => end();',
    id: 'M-F01',
    replace:
      '    if (host.current) start(host.current);\n    return undefined;',
    targetRelPath: 'packages/platejs/src/react/plate-view.tsx',
  },
  {
    description:
      'Watch document instead of configuration in useEditorReadOnly so editor.readOnly flips are missed.',
    expectedFailure: 'F-02',
    find: "    dependsOn: 'configuration',",
    id: 'M-F02',
    replace: "    dependsOn: 'document',",
    targetRelPath: 'packages/platejs/src/react/selectors.ts',
  },
  {
    description:
      'Skip server markup in PlateView so SSR HTML omits rendered document content.',
    expectedFailure: 'F-03',
    find: '  const [html] = useState(() => ({ __html: markupOf(editor, root) }));',
    id: 'M-F03',
    replace: "  const [html] = useState(() => ({ __html: '' }));",
    targetRelPath: 'packages/platejs/src/react/plate-view.tsx',
  },
  {
    description:
      'Disable createMemory equality retention so inline selectors return fresh references on every read.',
    expectedFailure: 'F-05',
    find: '    const value = last && isEqual(last.value, next) ? last.value : next;',
    id: 'M-F05',
    replace: '    const value = next;',
    targetRelPath: 'packages/platejs/src/react/selectors.ts',
  },
  {
    description:
      'Suppress slot watcher notification on node update so portals miss combined prop+structural commits.',
    expectedFailure: 'F-06',
    find: '          node = next;\n          watchers.tell();',
    id: 'M-F06',
    replace: '          node = next;',
    targetRelPath: 'packages/platejs/src/react/slots.ts',
  },
  {
    description:
      'Bypass createMemory in usePart getServerSnapshot so StrictMode hydration loses Object.is stability.',
    expectedFailure: 'F-07',
    find: '  return useSyncExternalStore(subscribe, read, read);',
    id: 'M-F07',
    replace:
      '  return useSyncExternalStore(subscribe, read, () => select(snapshot()));',
    targetRelPath: 'packages/platejs/src/react/selectors.ts',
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
