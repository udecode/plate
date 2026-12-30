import assert from 'node:assert/strict';

import {
  Activity,
  createElement,
  StrictMode,
  useLayoutEffect,
  useState,
} from 'react';
import { createRoot } from 'react-dom/client';

import {
  definePlugin,
  type Editor,
  nodeSchema,
  replace,
} from '../../../packages/platejs/src/core';
import { mountsOf } from '../../../packages/platejs/src/dom/mount';
import { useEditor } from '../../../packages/platejs/src/react/context';
import { EditorRoot } from '../../../packages/platejs/src/react/editor-root';
import {
  type EditorElementProps,
  nodeView,
} from '../../../packages/platejs/src/react/elements';
import { PlateView } from '../../../packages/platejs/src/react/plate-view';
import {
  createEditor,
  ParagraphPlugin,
} from '../../../packages/platejs/src/subpaths/root';
import {
  act,
  cleanupRoot,
  createParagraphEditor,
  makeContainer,
  mustPoint,
} from './helpers';

// F-01: <Activity> hide -> reveal preserves editable PlateView + live nodeView
// portals (createSlots re-publishes on re-subscribe) + <StrictMode> double-mount
// cleanup leaves 0 leaked mounted views.
export function checkF01(): string {
  const ActivityCard = ({ children }: EditorElementProps) =>
    createElement('div', { 'data-activity-card': 'true' }, children);

  const CardPlugin = definePlugin({
    key: 'activity-card',
    build: () => [
      ...nodeSchema({ type: 'activity-card' }, 'activity-card'),
      nodeView({ component: ActivityCard, type: 'activity-card' }),
    ],
  });

  const editor = createEditor({
    initialValue: [
      { children: [{ text: 'activity-initial' }], type: 'paragraph' },
      { children: [{ text: 'card-text' }], type: 'activity-card' },
    ],
    plugins: [ParagraphPlugin, CardPlugin],
  });

  const state: {
    capturedEditor: Editor | null;
    setMode: ((mode: 'hidden' | 'visible') => void) | null;
  } = { capturedEditor: null, setMode: null };

  function Probe({ onEditor }: { readonly onEditor: (ed: Editor) => void }) {
    const scoped = useEditor();
    useLayoutEffect(() => {
      onEditor(scoped);
    }, [onEditor, scoped]);
    return createElement(PlateView, { 'data-formal-editable': 'true' });
  }

  function ActivityHarness({
    onEditor,
    onReady,
    rootEditor,
  }: {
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
          readOnly: false,
        },
        createElement(Probe, { onEditor })
      )
    );
  }

  const container = makeContainer();
  const root = createRoot(container);
  try {
    act(() => {
      root.render(
        createElement(ActivityHarness, {
          onEditor: (ed) => {
            state.capturedEditor = ed;
          },
          onReady: (setter) => {
            state.setMode = setter;
          },
          rootEditor: editor,
        })
      );
    });
    assert.equal(state.capturedEditor, editor);
    assert.ok(state.setMode, 'ActivityHarness must bind mode setter');
    const { setMode } = state;

    const editable1 = container.querySelector<HTMLElement>(
      '[data-formal-editable="true"]'
    );
    assert.ok(editable1, 'visible Activity PlateView must mount');
    assert.equal(
      editable1.getAttribute('contenteditable'),
      'true',
      'visible Activity PlateView must be editable'
    );
    assert.equal(
      mountsOf(editor).size,
      1,
      'visible Activity must register 1 mounted view'
    );
    assert.ok(
      editable1.querySelector('[data-activity-card="true"]'),
      'visible Activity must mount nodeView portal'
    );

    // Hide under <Activity mode="hidden">: layout cleanup detaches DOM view cleanly
    act(() => {
      setMode('hidden');
    });
    assert.equal(
      mountsOf(editor).size,
      0,
      'hidden Activity must detach mounted view cleanly'
    );

    // Edit while hidden
    act(() => {
      editor.update((tx) => {
        const pt = mustPoint(tx.state.doc, [0, 0], 0);
        replace(tx, pt.pos, pt.pos, undefined, [{ text: 'B' }]);
      });
    });

    // Reveal under <Activity mode="visible">: PlateView remounts and nodeView portal re-attaches
    act(() => {
      setMode('visible');
    });
    assert.equal(
      mountsOf(editor).size,
      1,
      'revealed Activity must remount exactly 1 view'
    );
    assert.equal(
      editable1.getAttribute('contenteditable'),
      'true',
      'revealed Activity PlateView must stay contenteditable="true"'
    );
    assert.ok(
      editable1.querySelector('[data-activity-card="true"]'),
      'revealed Activity must restore nodeView portal'
    );
    assert.ok(
      editable1.textContent?.includes('Bactivity-initial'),
      'revealed Activity must reflect edits made while hidden'
    );

    const verBefore = editor.state.version;
    act(() => {
      editor.update((tx) => {
        const pt = mustPoint(tx.state.doc, [0, 0], 0);
        replace(tx, pt.pos, pt.pos, undefined, [{ text: 'C' }]);
      });
    });
    assert.ok(
      editor.state.version > verBefore,
      'revealed Activity editor must still accept live edits'
    );
    assert.ok(
      editable1.textContent?.includes('CBactivity-initial'),
      'revealed Activity DOM must update on subsequent commits'
    );
  } finally {
    cleanupRoot(root, container);
  }
  assert.equal(
    mountsOf(editor).size,
    0,
    'unmounted Activity must leak 0 mounted views'
  );
  editor.destroy();

  // <StrictMode> double-mount cleanup check
  const strictEditor = createParagraphEditor('strict-cleanup');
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
            { editor: strictEditor, readOnly: false },
            createElement(PlateView, { 'data-formal-editable': 'true' })
          )
        )
      );
    });
    assert.equal(
      mountsOf(strictEditor).size,
      1,
      'StrictMode double-mount must leave exactly 1 mounted DOM view'
    );
    act(() => {
      strictEditor.update((tx) => {
        const pt = mustPoint(tx.state.doc, [0, 0], 0);
        replace(tx, pt.pos, pt.pos, undefined, [{ text: '!' }]);
      });
    });
    assert.ok(
      strictContainer.textContent?.includes('!strict-cleanup'),
      'StrictMode mounted view must reflect commits'
    );
  } finally {
    cleanupRoot(strictRoot, strictContainer);
  }
  assert.equal(
    mountsOf(strictEditor).size,
    0,
    'unmounted StrictMode EditorRoot must leak 0 mounted views'
  );
  strictEditor.destroy();

  return 'Activity hide->reveal + portal re-attach + StrictMode 0 leaked views verified';
}
