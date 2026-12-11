import React, {
  type ReactNode,
  useInsertionEffect,
  useMemo,
  useRef,
} from 'react';

import { NodeApi, type NodeKey, type Path, PathApi, TextApi } from '../..';
import {
  hasAuthoredChangesAt,
  hasAuthoredRuntime,
  readAuthoredView,
} from '../../core/authored-runtime';
import { containsShadowAware } from '../../dom';
import { focusedElementOnPage } from '../../dom/plugin/dom-root-runtime';
import { getSnapshot } from '../editable/runtime-editor-api';
import type { ExternalTextAdapter } from '../external-text';
import {
  useClaimEditableDOMCommit,
  useEditableDOMRuntime,
} from '../hooks/use-claim-editable-dom-commit';
import { useEditorContext } from '../hooks/use-editor-context';
import { useEditorSelector } from '../hooks/use-editor-selector';
import { useIsomorphicLayoutEffect } from '../hooks/use-isomorphic-layout-effect';
import type { ReactRuntimeEditor } from '../plugin/react-editor';

type EditableExternalTextProjection = Readonly<{
  childKeys: readonly NodeKey[] | null;
  detachedVersion: number;
  eligible: boolean;
  path: Path | null;
  textKey: NodeKey | null;
}>;

const sameNodeKeys = (
  a: readonly NodeKey[] | null,
  b: readonly NodeKey[] | null
) =>
  a === b ||
  (!!a &&
    !!b &&
    a.length === b.length &&
    a.every((key, index) => key === b[index]));

const sameProjection = (
  a: EditableExternalTextProjection,
  b: EditableExternalTextProjection
) =>
  a.detachedVersion === b.detachedVersion &&
  a.eligible === b.eligible &&
  a.textKey === b.textKey &&
  (a.path === b.path ||
    (!!a.path && !!b.path && PathApi.equals(a.path, b.path))) &&
  sameNodeKeys(a.childKeys, b.childKeys);

const readProjection = (
  editor: ReactRuntimeEditor,
  elementKey: NodeKey,
  detachedVersion: number
): EditableExternalTextProjection => {
  const snapshot = getSnapshot(editor);
  const path = snapshot.index.pathOf(elementKey);
  if (!path) {
    return {
      childKeys: null,
      detachedVersion,
      eligible: false,
      path: null,
      textKey: null,
    };
  }
  const element = editor.read.nodes.get(path)?.[0];
  if (!NodeApi.isElement(element)) {
    return {
      childKeys: null,
      detachedVersion,
      eligible: false,
      path: null,
      textKey: null,
    };
  }

  let eligible =
    element.children.length === 1 && TextApi.isText(element.children[0]);

  if (eligible && hasAuthoredRuntime(editor)) {
    const view = readAuthoredView(editor);
    if (view && !('preview' in view)) {
      if ('intent' in view && view.intent === 'propose') {
        eligible = false;
      } else if (hasAuthoredChangesAt(editor, path)) {
        eligible = false;
      }
    }
  }

  if (eligible) {
    return {
      childKeys: null,
      detachedVersion,
      eligible: true,
      path,
      textKey: snapshot.index.keyAt([...path, 0]) ?? null,
    };
  }

  const childKeys: NodeKey[] = [];
  for (let index = 0; index < element.children.length; index += 1) {
    const childKey = snapshot.index.keyAt([...path, index]);
    if (childKey) childKeys.push(childKey);
  }
  return { childKeys, detachedVersion, eligible: false, path, textKey: null };
};

/** The stable noneditable host owns no canonical Text DOM and unmounts cleanly on fallback. */
const EditableExternalTextHost = <TConfig,>({
  adapter,
  ariaLabel,
  config,
  elementKey,
  elementPath,
  remountVersion,
  textKey,
}: {
  adapter: ExternalTextAdapter<TConfig>;
  ariaLabel: string;
  config: TConfig;
  elementKey: NodeKey;
  elementPath: Path;
  remountVersion: number;
  textKey: NodeKey | null;
}) => {
  const runtime = useEditableDOMRuntime();
  const host = useRef<HTMLSpanElement>(null);
  const releaseClaimRef = useRef<(() => void) | null>(null);
  const registration = useRef<{
    destroy: (expectFocusHandOff?: boolean) => void;
    update: (config: TConfig) => void;
  } | null>(null);

  useClaimEditableDOMCommit();
  useInsertionEffect(() => {
    if (!runtime || !textKey) return undefined;
    releaseClaimRef.current?.();
    releaseClaimRef.current = runtime.externalText.claimExternalProjection(
      elementKey,
      textKey
    );

    return () => {
      releaseClaimRef.current?.();
      releaseClaimRef.current = null;
    };
  }, [elementKey, runtime, textKey]);

  useIsomorphicLayoutEffect(() => {
    if (!runtime || !textKey) return undefined;
    if (!releaseClaimRef.current) {
      releaseClaimRef.current = runtime.externalText.claimExternalProjection(
        elementKey,
        textKey
      );
    }

    return () => {
      releaseClaimRef.current?.();
      releaseClaimRef.current = null;
    };
  }, [elementKey, runtime, textKey]);

  useIsomorphicLayoutEffect(() => {
    const hostElement = host.current;
    if (!runtime || !hostElement) {
      throw new Error('externalText must mount inside EditorContent.');
    }
    const mounted = runtime.externalText.register({
      adapter,
      config,
      elementKey,
      host: hostElement,
    });
    registration.current = mounted;
    return () => {
      const hadFocus = containsShadowAware(
        hostElement,
        focusedElementOnPage(hostElement)
      );
      if (registration.current === mounted) registration.current = null;
      mounted.destroy(hadFocus);
      if (hadFocus) {
        runtime.externalText.handOffFocusAfterUnmount(hostElement);
      }
    };
    // Config updates share the mounted view; only its adapter, owner, or detached remount replaces it.
  }, [adapter, elementKey, remountVersion, runtime]);
  useIsomorphicLayoutEffect(() => {
    registration.current?.update(config);
  });

  return (
    <span
      aria-label={ariaLabel}
      contentEditable={false}
      data-editor-external-text=""
      data-editor-external-text-path={elementPath.join(',')}
      ref={host}
      role="group"
      style={{ display: 'block' }}
    />
  );
};

/** Resolve live eligibility and swap cleanly between the external host and native fallback children. */
export const EditableExternalText = <TConfig,>({
  adapter,
  ariaLabel,
  config,
  elementKey,
  fallback,
  renderFallbackChildren,
}: {
  adapter: ExternalTextAdapter<TConfig>;
  ariaLabel: string;
  config: TConfig;
  elementKey: NodeKey;
  fallback?: (children: ReactNode) => ReactNode;
  renderFallbackChildren: (childKeys: readonly NodeKey[]) => ReactNode;
}) => {
  const editor = useEditorContext();
  const runtime = useEditableDOMRuntime();
  useClaimEditableDOMCommit();
  runtime?.externalText.markHasExternalProjection();
  const hasAuthored = hasAuthoredRuntime(editor);
  const dependsOn = useMemo(
    () =>
      hasAuthored
        ? (['authored', { nodeKey: elementKey }] as const)
        : ({ nodeKey: elementKey } as const),
    [elementKey, hasAuthored]
  );
  const projection = useEditorSelector(
    (current) =>
      readProjection(
        current as unknown as ReactRuntimeEditor,
        elementKey,
        runtime?.externalText.detachedVersion(elementKey) ?? 0
      ),
    {
      dependsOn,
      equalityFn: sameProjection,
    }
  );

  const fallbackChildKeys =
    projection.path && !projection.eligible ? projection.childKeys : null;

  useIsomorphicLayoutEffect(() => {
    if (!runtime || !fallbackChildKeys || fallbackChildKeys.length === 0) {
      return undefined;
    }
    const release =
      runtime.externalText.claimExternalFallback(fallbackChildKeys);
    for (const childKey of fallbackChildKeys) {
      runtime.externalText.assertNativeProjection(childKey);
    }

    return release;
  }, [fallbackChildKeys, runtime]);

  if (!projection.path) return null;

  if (projection.eligible) {
    return (
      <EditableExternalTextHost
        adapter={adapter}
        ariaLabel={ariaLabel}
        config={config}
        elementKey={elementKey}
        elementPath={projection.path}
        remountVersion={projection.detachedVersion}
        textKey={projection.textKey}
      />
    );
  }

  const children = renderFallbackChildren(projection.childKeys ?? []);

  return fallback ? fallback(children) : children;
};
