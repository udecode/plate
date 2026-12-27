import assert from 'node:assert/strict';

import {
  Activity,
  createElement,
  StrictMode,
  useLayoutEffect,
  useState,
} from 'react';
import { createRoot } from 'react-dom/client';

import type { Editor } from '../../../packages/platejs/src/core';
import { getMountedViewsForEditor } from '../../../packages/platejs/src/dom/drag-registry';
import { useEditor } from '../../../packages/platejs/src/react/context';
import { PlateView } from '../../../packages/platejs/src/react/plate-view';
import { EditorRoot } from '../../../packages/platejs/src/react/plate-view-root';
import { textInsertAt } from '../../../packages/platejs/src/subpaths/root';
import {
  act,
  cleanupRoot,
  createParagraphEditor,
  makeContainer,
} from './helpers';

// F-01: <Activity> hide -> reveal + <EditorRoot> retire -> remount revival
// (never permanently readOnly, zero direct retireView/reviveEditorView calls)
// + <StrictMode> double-mount cleanup (0 leaked views/listeners).
export function checkF01(): string {
  const editor = createParagraphEditor('activity-initial');
  const state: {
    capturedScoped: Editor | null;
    commitCount: number;
    setMode: ((mode: 'hidden' | 'visible') => void) | null;
  } = { capturedScoped: null, commitCount: 0, setMode: null };

  const handleCommit = () => {
    state.commitCount += 1;
  };
  const handleEditor = (ed: Editor) => {
    state.capturedScoped = ed;
  };

  function Probe({ onEditor }: { readonly onEditor: (ed: Editor) => void }) {
    const scoped = useEditor();
    useLayoutEffect(() => {
      onEditor(scoped);
    }, [onEditor, scoped]);
    return createElement(PlateView);
  }

  function ActivityHarness({
    onCommit,
    onEditor,
    onReady,
    rootEditor,
  }: {
    readonly onCommit: () => void;
    readonly onEditor: (ed: Editor) => void;
    readonly onReady: (setter: (mode: 'hidden' | 'visible') => void) => void;
    readonly rootEditor: Editor;
  }) {
    const [mode, setModeState] = useState<'hidden' | 'visible'>('visible');
    useLayoutEffect(() => {
      onReady(setModeState);
    }, [onReady]);
    return createElement(
      Activity,
      { mode },
      createElement(
        EditorRoot,
        {
          editor: rootEditor,
          onCommit,
          readOnly: false,
        },
        createElement(Probe, { onEditor })
      )
    );
  }

  let retiredScoped: Editor | null = null;
  const container = makeContainer();
  const root = createRoot(container);
  try {
    act(() => {
      root.render(
        createElement(ActivityHarness, {
          onCommit: handleCommit,
          onEditor: handleEditor,
          onReady: (setter) => {
            state.setMode = setter;
          },
          rootEditor: editor,
        })
      );
    });
    assert.ok(state.capturedScoped, 'EditorRoot must provide a scoped view');
    assert.ok(state.setMode, 'ActivityHarness must bind mode setter');
    const scoped: Editor = state.capturedScoped;
    retiredScoped = scoped;
    const { setMode } = state;
    assert.notEqual(
      scoped,
      editor,
      'EditorRoot with readOnly must create a scoped view'
    );
    const editable1 = container.querySelector<HTMLElement>(
      '[data-editor="true"]'
    );
    assert.ok(editable1, 'visible Activity PlateView must mount editable');
    assert.equal(
      editable1.getAttribute('contenteditable'),
      'true',
      'visible Activity PlateView must be editable'
    );
    assert.equal(
      scoped.state.readOnly,
      false,
      'visible Activity view must be editable'
    );

    act(() => {
      editor.tx((tx) => textInsertAt(tx, { offset: 0, path: [0, 0] }, 'A'));
    });
    assert.equal(
      state.commitCount,
      1,
      'visible Activity EditorRoot must receive commits'
    );

    act(() => {
      setMode('hidden');
    });
    const commitsWhileHidden = state.commitCount;
    act(() => {
      editor.tx((tx) => textInsertAt(tx, { offset: 0, path: [0, 0] }, 'B'));
    });
    assert.equal(
      state.commitCount,
      commitsWhileHidden,
      'hidden Activity EditorRoot must detach commit observers'
    );

    act(() => {
      setMode('visible');
    });
    assert.equal(
      scoped.state.readOnly,
      false,
      'revealed Activity EditorRoot must not stay permanently readOnly'
    );
    assert.equal(
      editable1.getAttribute('contenteditable'),
      'true',
      'revealed Activity PlateView must stay contenteditable="true"'
    );
    const beforeRevealTx = scoped.state.docVersion;
    act(() => {
      scoped.tx((tx) => textInsertAt(tx, { offset: 0, path: [0, 0] }, 'C'));
    });
    assert.ok(
      scoped.state.docVersion > beforeRevealTx,
      'revealed Activity scoped view must still accept edits'
    );
    assert.equal(
      state.commitCount,
      commitsWhileHidden + 1,
      'revealed Activity EditorRoot must re-subscribe to commits'
    );
  } finally {
    // Real React unmount runs EditorRoot's useInsertionEffect cleanup -> retireView()
    cleanupRoot(root, container);
  }

  assert.ok(retiredScoped, 'first EditorRoot must have produced a scoped view');
  assert.equal(
    retiredScoped.state.readOnly,
    true,
    'unmounted EditorRoot must retire its scoped view (readOnly=true)'
  );

  // Mount a fresh <Activity><EditorRoot editor={retiredScoped}><PlateView /></EditorRoot></Activity>:
  // EditorRoot's real useInsertionEffect must revive the retired parent view via VIEW_REVIVERS
  // so PlateView is editable and Activity hide->reveal stays live without any direct retire/revive call.
  const reviveState: {
    capturedScoped: Editor | null;
    commitCount: number;
    setMode: ((mode: 'hidden' | 'visible') => void) | null;
  } = { capturedScoped: null, commitCount: 0, setMode: null };

  const reviveContainer = makeContainer();
  const reviveRoot = createRoot(reviveContainer);
  try {
    act(() => {
      reviveRoot.render(
        createElement(ActivityHarness, {
          onCommit: () => {
            reviveState.commitCount += 1;
          },
          onEditor: (ed) => {
            reviveState.capturedScoped = ed;
          },
          onReady: (setter) => {
            reviveState.setMode = setter;
          },
          rootEditor: retiredScoped,
        })
      );
    });
    assert.ok(
      reviveState.capturedScoped,
      'remounted EditorRoot must provide a scoped view'
    );
    assert.ok(reviveState.setMode, 'remounted ActivityHarness must bind mode');
    const revivedScoped = reviveState.capturedScoped;
    const setReviveMode = reviveState.setMode;
    const revivedEditable = reviveContainer.querySelector<HTMLElement>(
      '[data-editor="true"]'
    );
    assert.ok(
      revivedEditable,
      'remounted Activity PlateView must mount [data-editor="true"]'
    );
    assert.equal(
      retiredScoped.state.readOnly,
      false,
      'EditorRoot remount must revive retired scoped view (not stay permanently readOnly)'
    );
    assert.equal(
      revivedScoped.state.readOnly,
      false,
      'child scoped view over revived parent must be editable'
    );
    assert.equal(
      revivedEditable.getAttribute('contenteditable'),
      'true',
      'PlateView over revived EditorRoot view must render contenteditable="true"'
    );

    act(() => {
      setReviveMode('hidden');
    });
    act(() => {
      setReviveMode('visible');
    });
    assert.equal(
      revivedEditable.getAttribute('contenteditable'),
      'true',
      'revealed Activity PlateView over revived view must stay contenteditable="true"'
    );
    const verBefore = revivedScoped.state.docVersion;
    const commitsBefore = reviveState.commitCount;
    act(() => {
      revivedScoped.tx((tx) =>
        textInsertAt(tx, { offset: 0, path: [0, 0] }, 'D')
      );
    });
    assert.ok(
      revivedScoped.state.docVersion > verBefore,
      'revived EditorRoot view must accept edits after Activity reveal'
    );
    assert.equal(
      reviveState.commitCount,
      commitsBefore + 1,
      'revived EditorRoot must deliver onCommit after Activity reveal'
    );
  } finally {
    cleanupRoot(reviveRoot, reviveContainer);
  }

  const strictEditor = createParagraphEditor('strict-cleanup');
  let strictCommits = 0;
  const strictContainer = makeContainer();
  const strictRoot = createRoot(strictContainer);
  try {
    act(() => {
      strictRoot.render(
        createElement(
          StrictMode,
          null,
          createElement(
            EditorRoot,
            {
              editor: strictEditor,
              onCommit: () => {
                strictCommits += 1;
              },
              readOnly: false,
            },
            createElement(PlateView)
          )
        )
      );
    });
    act(() => {
      strictEditor.tx((tx) =>
        textInsertAt(tx, { offset: 0, path: [0, 0] }, '!')
      );
    });
    assert.equal(
      strictCommits,
      1,
      'StrictMode EditorRoot must attach exactly 1 commit listener'
    );
    assert.equal(
      getMountedViewsForEditor(strictEditor).length,
      1,
      'StrictMode double-mount must leave exactly 1 mounted DOM view'
    );
  } finally {
    cleanupRoot(strictRoot, strictContainer);
  }

  assert.equal(
    getMountedViewsForEditor(strictEditor).length,
    0,
    'unmounted StrictMode EditorRoot must leak 0 mounted views'
  );
  strictEditor.tx((tx) => textInsertAt(tx, { offset: 0, path: [0, 0] }, '?'));
  assert.equal(
    strictCommits,
    1,
    'unmounted StrictMode EditorRoot must leak 0 commit listeners'
  );

  return 'Activity hide->reveal + EditorRoot unmount-retire/remount-revive verified + StrictMode 0 leaked views/listeners';
}
