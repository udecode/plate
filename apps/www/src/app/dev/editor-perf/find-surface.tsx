'use client';

import {
  childrenGet,
  definePlugin,
  getPluginStore,
  markSchema,
  nodeFindTextRanges,
  property,
} from 'platejs';
import { BaseFindPlugin, findSearch, findSetActiveIndex } from 'platejs/find';
import {
  EditorContent,
  EditorLeaf,
  type EditorLeafProps,
  EditorRoot,
  hiddenBoundaries,
  decorations,
  useCreateEditor,
  markView,
  withReactExtensions,
} from 'platejs/react';
import * as React from 'react';

import { FindKit } from '@/registry/components/editor/find';

import {
  type FindSurfaceHandle,
  createFindSurfaceHandle,
} from './_find-surface/handle';
import {
  type BurstState,
  type DecorationManagerLike,
  beforeDeferredRefresh,
  busyWait,
  counters,
  delay,
} from './_find-surface/probe';
import {
  FIND_DENSE_QUERY,
  FIND_LEAF_MARK,
  type FindAction,
  type FindArm,
  type FindBurst,
  type FindDocSpec,
  buildFindValue,
} from './find-workload';

export type { FindSurfaceHandle } from './_find-surface/handle';

const FindLeafSchema = definePlugin({
  key: FIND_LEAF_MARK,
  build: () => [
    markSchema(
      FIND_LEAF_MARK,
      property.boolean({ default: false, omitDefault: true })
    ),
  ],
});

function FindCountedLeaf(props: EditorLeafProps<typeof FindLeafSchema>) {
  React.useLayoutEffect(() => {
    counters.leafCommits += 1;
  });

  return <EditorLeaf {...props} />;
}

const FindLeafPlugin = withReactExtensions(FindLeafSchema, () => [
  markView({ component: FindCountedLeaf, mark: FindLeafSchema.key }),
]);

export function FindSurface({
  handleRef,
  mountKey,
  spec,
}: {
  handleRef: React.Ref<FindSurfaceHandle>;
  mountKey: number;
  spec: FindDocSpec;
}) {
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const plantRef = React.useRef(0);
  const firstFrameRef = React.useRef<(() => void) | null>(null);
  const managerRef = React.useRef<DecorationManagerLike | null>(null);
  const burstRef = React.useRef<BurstState | null>(null);
  const [initialValue] = React.useState(() => buildFindValue(spec.blocks));
  const editor = useCreateEditor({
    plugins: [FindLeafPlugin, ...FindKit],
    initialValue,
  });

  React.useEffect(
    () =>
      getPluginStore(editor, BaseFindPlugin).subscribe(() => {
        counters.storeWrites += 1;
      }),
    [editor]
  );

  React.useEffect(() => {
    const container =
      containerRef.current ??
      (() => {
        throw new Error('Find surface has no container');
      })();

    // Plite handles Backspace on keydown, so a trusted step may dispatch no
    // beforeinput; both events count as the step's input.
    const onInput = (event: Event) => {
      counters.inputEvents += 1;
      if (!event.isTrusted) counters.untrustedInputs += 1;
      if (
        event.isTrusted &&
        event instanceof InputEvent &&
        event.inputType === 'insertText'
      ) {
        counters.insertTextAt = event.timeStamp;
      }
      const check = event.isTrusted ? firstFrameRef.current : null;
      if (check) beforeDeferredRefresh(check);
    };
    const onKeydown = (event: KeyboardEvent) => {
      onInput(event);
      counters.keydownAt = event.timeStamp;
      counters.keydownKey = event.key;
      if (plantRef.current > 0) {
        busyWait(plantRef.current);
        plantRef.current = 0;
      }
    };

    container.addEventListener('keydown', onKeydown, true);
    container.addEventListener('beforeinput', onInput, true);

    return () => {
      container.removeEventListener('keydown', onKeydown, true);
      container.removeEventListener('beforeinput', onInput, true);
    };
  }, []);

  React.useEffect(() => {
    if (spec.query) {
      findSearch(editor, spec.query);
      if (spec.wrongActiveIndex !== undefined) {
        findSetActiveIndex(editor, spec.wrongActiveIndex);
      }
    } else {
      // Coverage lists only functions that have run, so a document without a
      // query runs the search function once, before any counted step.
      nodeFindTextRanges({ children: childrenGet(editor) }, FIND_DENSE_QUERY, {
        caseSensitive: false,
      });
    }
  }, [editor, spec.wrongActiveIndex, spec.query]);

  React.useImperativeHandle(
    handleRef,
    () =>
      createFindSurfaceHandle({
        burstRef,
        containerRef,
        editor,
        firstFrameRef,
        managerRef,
        mountKey,
        plantRef,
        rendering: spec.rendering,
      }),
    [editor, mountKey, spec.rendering]
  );

  return (
    <div ref={containerRef} className="h-[70vh] overflow-auto p-4">
      <EditorRoot editor={editor}>
        <EditorContent
          features={[decorations(), hiddenBoundaries()]}
          className="min-h-[70vh] outline-none"
          spellCheck={false}
          virtualized={spec.rendering === 'virtualized'}
        />
      </EditorRoot>
    </div>
  );
}

export function useFindHarness() {
  const [mounted, setMounted] = React.useState<{
    key: number;
    spec: FindDocSpec;
  } | null>(null);
  const handleRef = React.useRef<FindSurfaceHandle | null>(null);
  const keyRef = React.useRef(0);
  const harness = React.useMemo(() => {
    const requireHandle = () =>
      handleRef.current ??
      (() => {
        throw new Error('No Find document is mounted');
      })();

    return {
      arm: (options: FindArm) => requireHandle().arm(options),
      between: () => requireHandle().between(),
      burst: (burst: FindBurst) => requireHandle().burst(burst),
      finish: (burst: FindBurst) => requireHandle().finish(burst),
      mount: async (spec: FindDocSpec) => {
        keyRef.current += 1;
        const key = keyRef.current;
        const deadline = performance.now() + 180_000;

        setMounted({ key, spec });
        while (handleRef.current?.mountKey !== key) {
          if (performance.now() > deadline) {
            throw new Error(`Find document ${spec.id} did not mount`);
          }
          await delay(16);
        }
        await delay(100);

        return requireHandle().readBack();
      },
      prepare: ({ action, index }: { action: FindAction; index: number }) =>
        requireHandle().prepare(action, index),
      readBack: () => requireHandle().readBack(),
      unmount: async () => {
        setMounted(null);
        await delay(50);
      },
    };
  }, []);

  return { handleRef, harness, mounted };
}

export type FindHarness = ReturnType<typeof useFindHarness>['harness'];
