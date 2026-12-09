import React, { type ReactNode, memo } from 'react';

import type {
  CompiledBlockWidget,
  CompiledInlineWidget,
  InlineReplaceSlice,
  ResolvedBlockFold,
} from '../decoration-source';
import { ROOT_CONTAINER_KEY } from '../decoration-structural';
import {
  useClaimEditableDOMCommit,
  useEditableDOMRuntime,
} from '../hooks/use-claim-editable-dom-commit';
import { useIsomorphicLayoutEffect } from '../hooks/use-isomorphic-layout-effect';

function DecorationWidgetRendererInner({
  render,
}: {
  render: () => ReactNode;
  value?: unknown;
}) {
  return <>{render()}</>;
}

const DecorationWidgetRenderer = memo(
  DecorationWidgetRendererInner,
  (prev, next) =>
    prev.value !== undefined || next.value !== undefined
      ? Object.is(prev.value, next.value)
      : Object.is(prev.render, next.render)
);
DecorationWidgetRenderer.displayName = 'DecorationWidgetRenderer';

export const InlineWidgetHost = ({
  widget,
}: {
  widget: CompiledInlineWidget<ReactNode>;
}) => (
  <span
    {...widget.attributes}
    contentEditable={false}
    data-editor-decoration-key={widget.key}
    data-editor-decoration-offset={widget.offset}
    data-editor-decoration-side={widget.side}
    data-editor-decoration-widget="true"
    data-editor-root-chrome-ignore="true"
  >
    <DecorationWidgetRenderer render={widget.render} value={widget.value} />
  </span>
);

export const InlineReplaceHost = ({
  replace,
}: {
  replace: InlineReplaceSlice<ReactNode>;
}) => (
  <span
    {...replace.attributes}
    contentEditable={false}
    data-editor-decoration-key={replace.key}
    data-editor-decoration-replace="true"
    data-editor-length={replace.end - replace.start}
    data-editor-replace-end={replace.end}
    data-editor-replace-start={replace.start}
    data-editor-root-chrome-ignore="true"
  >
    {!replace.isContinuation && replace.render ? (
      <DecorationWidgetRenderer render={replace.render} value={replace.value} />
    ) : null}
  </span>
);

export const BlockWidgetHost = ({
  widget,
}: {
  widget: CompiledBlockWidget<ReactNode>;
}) => {
  const Tag = widget.as;

  return (
    <Tag
      {...widget.attributes}
      contentEditable={false}
      data-editor-decoration-block="true"
      data-editor-decoration-key={widget.key}
      data-editor-decoration-side={widget.side}
      data-editor-decoration-widget="true"
      data-editor-root-chrome-ignore="true"
    >
      <DecorationWidgetRenderer render={widget.render} value={widget.value} />
    </Tag>
  );
};

export const BlockFoldHost = ({
  fold,
  measureFoldHost,
}: {
  fold: ResolvedBlockFold<ReactNode>;
  measureFoldHost?: (element: HTMLElement | null) => void;
}) => {
  const coverage = useEditableDOMRuntime()?.domCoverage;
  const onMaterializeRef = React.useRef(fold.onMaterialize);

  useIsomorphicLayoutEffect(() => {
    onMaterializeRef.current = fold.onMaterialize;
  }, [fold.onMaterialize]);

  useClaimEditableDOMCommit();

  useIsomorphicLayoutEffect(() => {
    if (!coverage || fold.coveredPaths.length === 0) return undefined;

    const anchorPath = fold.coveredPaths[0];
    const focusPath = fold.coveredPaths.at(-1) ?? anchorPath;

    return coverage.registerBoundary({
      anchor: { type: 'placeholder' as const },
      boundaryId: fold.boundaryId,
      copyPolicy: fold.copyPolicy,
      coveredPathRanges: [
        {
          anchor: anchorPath,
          focus: focusPath,
        },
      ],
      coveredRuntimeRanges: [
        {
          anchor: fold.fromNodeKey,
          focus: fold.toNodeKey,
        },
      ],
      ownerNodeKey:
        fold.containerKey === ROOT_CONTAINER_KEY ? null : fold.containerKey,
      ownerPath: fold.parentPath,
      reason: fold.coverageReason,
      selectionPolicy: 'skip',
      state: 'intentionally-hidden',
      version: 1,
    });
  }, [coverage, fold]);

  const hasMaterialize = Boolean(fold.onMaterialize);

  useIsomorphicLayoutEffect(() => {
    if (!coverage || !hasMaterialize) return undefined;

    return coverage.registerMaterializeHandler(
      (targetBoundary, materializeReason, options) => {
        if (targetBoundary.boundaryId !== fold.boundaryId) {
          return false;
        }

        const handler = onMaterializeRef.current;

        if (!handler) return false;
        handler({
          ...(options.range !== undefined ? { range: options.range } : {}),
          reason: materializeReason,
        });

        return true;
      }
    );
  }, [coverage, fold.boundaryId, hasMaterialize]);

  const Tag = fold.as;

  return (
    <Tag
      {...fold.attributes}
      contentEditable={false}
      data-editor-decoration-block="true"
      data-editor-decoration-key={fold.key}
      data-editor-decoration-replace="true"
      data-editor-dom-coverage-boundary={fold.boundaryId}
      data-editor-dom-coverage-edge="anchor"
      data-editor-fold-host-key={fold.fromNodeKey}
      data-editor-root-chrome-ignore="true"
      ref={measureFoldHost}
    >
      {fold.render ? (
        <DecorationWidgetRenderer render={fold.render} value={fold.value} />
      ) : null}
    </Tag>
  );
};
