'use client';

import {
  BaseCodeBlockPlugin,
  type Editor,
  type Element,
  RangeApi,
} from 'platejs';
import { applyDiagnosticActions } from 'platejs/diagnostics';
import { BaseLintPlugin, type LintFinding, type LintRule } from 'platejs/lint';
import { BaseLockPlugin } from 'platejs/lock';
import {
  type EditableSiblingProps,
  toReactPlugin,
  useEditor,
  useEditorEditableElement,
  useEditorFocused,
  useEditorReadOnly,
  useEditorSelector,
  usePluginStore,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  FloatingPopover,
  FloatingPopoverAnchor,
  FloatingPopoverContent,
} from '@/registry/components/editor/floating-popover';
import { useYieldFloatingToolbar } from '@/registry/components/editor/toolbar-overlay';
import { useVisibleAnchor } from '@/registry/hooks/use-visible-anchor';

export const isProse = (editor: Editor, block: Element) => {
  const codeBlock = editor.plugin(BaseCodeBlockPlugin);

  return !codeBlock.installed || block.type !== codeBlock.schema.type;
};

export const fillerWords: LintRule = {
  id: 'style/filler-words',
  severity: 'warning',
  check: (text, { block, editor }) => {
    if (!isProse(editor, block)) return [];

    let previousEnd = 0;

    return Array.from(
      text.matchAll(/\b(?:actually|basically|really|very)\b/gi),
      (match) => {
        const after = match.index + match[0].length;
        const spaceBefore =
          match.index > previousEnd && text[match.index - 1] === ' ';
        const start = spaceBefore ? match.index - 1 : match.index;
        const end = !spaceBefore && text[after] === ' ' ? after + 1 : after;

        previousEnd = end;

        return {
          start,
          end,
          message: `Cut the filler word "${match[0]}".`,
          fixes: [{ label: 'Remove', text: '' }],
        };
      }
    );
  },
};

export const commaSpacing: LintRule = {
  id: 'style/comma-spacing',
  severity: 'error',
  check: (text, { block, editor }) =>
    isProse(editor, block)
      ? Array.from(text.matchAll(/ , ?/g), (match) => ({
          start: match.index,
          end: match.index + match[0].length,
          message: 'Remove the space before commas.',
          fixes: [{ label: 'Remove space', text: ', ' }],
        }))
      : [],
};

const SEVERITY_DOT: Record<'error' | 'info' | 'warning', string> = {
  error: 'bg-destructive',
  info: 'bg-sky-600 dark:bg-sky-400',
  warning: 'bg-amber-600 dark:bg-amber-400',
};

const SEVERITY_ORDER: Record<LintFinding['severity'], number> = {
  error: 3,
  info: 1,
  warning: 2,
};

const HOVER_OPEN_DELAY_MS = 140;
const HOVER_CLOSE_DELAY_MS = 180;

const clearTimer = (
  ref: React.RefObject<number | null>,
  kindRef: React.RefObject<'close' | 'open' | null>
) => {
  if (ref.current !== null) {
    window.clearTimeout(ref.current);
    ref.current = null;
  }
  kindRef.current = null;
};

const restartTimer = (
  ref: React.RefObject<number | null>,
  kindRef: React.RefObject<'close' | 'open' | null>,
  kind: 'close' | 'open',
  delayMs: number,
  callback: () => void
) => {
  clearTimer(ref, kindRef);
  kindRef.current = kind;
  ref.current = window.setTimeout(() => {
    ref.current = null;
    kindRef.current = null;
    callback();
  }, delayMs);
};

/** Apply the primary fix for the highest-severity finding at the caret. */
export function applyPrimaryLintFix(editor: Editor): boolean {
  const lint = editor.plugin(BaseLintPlugin);
  const primary = lint.api.at()[0];

  if (!primary || primary.fixes.length === 0) return false;

  return Boolean(lint.update.fix(primary.id));
}

/** Apply every fixable lint finding in one atomic, single-undo transaction. */
export function fixAllLintFindings(
  editor: Editor,
  findings?: readonly LintFinding[]
): number {
  const lint = editor.plugin(BaseLintPlugin);
  const targets = (findings ?? lint.api.findings()).filter(
    (finding) => finding.fixes.length > 0
  );

  if (targets.length === 0) return 0;

  return applyDiagnosticActions(
    editor,
    targets.map((finding) => ({ diagnosticId: finding.id }))
  ).appliedCount;
}

/** Findings in document order, read again whenever the list changes. */
export function useLintFindings() {
  const lint = useEditor().plugin(BaseLintPlugin);

  return React.useSyncExternalStore(
    lint.store.subscribe,
    lint.api.findings,
    lint.api.findings
  );
}

/** Findings under the selection focus, ordered by severity descending. */
export function useLintFindingsAt() {
  const editor = useEditor();
  const lint = editor.plugin(BaseLintPlugin);
  const subscribe = React.useCallback(
    (onChange: () => void) => {
      const offStore = lint.store.subscribe(onChange);
      const offCommit = editor.subscribeCommit(onChange);

      return () => {
        offStore();
        offCommit();
      };
    },
    [editor, lint]
  );

  return React.useSyncExternalStore(subscribe, lint.api.at, lint.api.at);
}

export function LintPopover({
  editableRef,
  nonDismissableRuleIds,
}: EditableSiblingProps &
  Readonly<{ nonDismissableRuleIds?: ReadonlySet<string> }>) {
  const editor = useEditor();
  const lint = editor.plugin(BaseLintPlugin);
  const caretFindings = useLintFindingsAt();
  const allFindings = useLintFindings();
  const version = usePluginStore(BaseLintPlugin, 'version');
  const focused = useEditorFocused();
  const readOnly = useEditorReadOnly();
  const editableElement = useEditorEditableElement(editor);
  const [closed, setClosed] = React.useState<Readonly<{
    id: string;
    ruleId: string;
  }> | null>(null);
  const [hoveredIds, setHoveredIds] = React.useState<readonly string[] | null>(
    null
  );
  const [layoutTick, setLayoutTick] = React.useState(0);
  const hoverTimerRef = React.useRef<number | null>(null);
  const hoverTimerKindRef = React.useRef<'close' | 'open' | null>(null);
  const hoveredSpanRef = React.useRef<HTMLElement | null>(null);

  const closeHover = React.useCallback(() => {
    clearTimer(hoverTimerRef, hoverTimerKindRef);
    hoveredSpanRef.current = null;
    setHoveredIds(null);
  }, []);

  const dismissHover = React.useCallback(() => {
    clearTimer(hoverTimerRef, hoverTimerKindRef);
    setHoveredIds(null);
  }, []);

  const scheduleHoverClose = React.useCallback(() => {
    restartTimer(
      hoverTimerRef,
      hoverTimerKindRef,
      'close',
      HOVER_CLOSE_DELAY_MS,
      () => {
        hoveredSpanRef.current = null;
        setHoveredIds(null);
      }
    );
  }, []);

  const cancelHoverClose = React.useCallback(() => {
    if (hoverTimerKindRef.current === 'close') {
      clearTimer(hoverTimerRef, hoverTimerKindRef);
    }
  }, []);

  const { manualRange, matchesFinding } = useEditorSelector(
    (current) => {
      const selection = current.read.selection();
      const currentLint = current.plugin(BaseLintPlugin);
      const currentFindings = currentLint.api.at();
      const expanded =
        selection !== null &&
        RangeApi.isRange(selection) &&
        !RangeApi.isCollapsed(selection);
      const matched =
        expanded &&
        currentFindings.some((item) => {
          const itemRange = currentLint.api.range(item.id);

          return itemRange !== null && RangeApi.equals(selection, itemRange);
        });

      return {
        manualRange: expanded && !matched,
        matchesFinding: matched,
      };
    },
    {
      equalityFn: (a, b) =>
        a.manualRange === b.manualRange &&
        a.matchesFinding === b.matchesFinding,
    }
  );

  const caretOpen =
    caretFindings.length > 0 &&
    focused &&
    !readOnly &&
    !manualRange &&
    closed === null;

  const hoveredFindings = React.useMemo(() => {
    if (caretOpen || readOnly || manualRange || !hoveredIds?.length) {
      return [];
    }

    const closedIds =
      closed !== null
        ? new Set(caretFindings.map((finding) => finding.id))
        : null;
    const byId = new Map(allFindings.map((finding) => [finding.id, finding]));

    return hoveredIds
      .filter((id) => !closedIds?.has(id))
      .map((id) => byId.get(id))
      .filter((finding): finding is LintFinding => finding !== undefined);
  }, [
    allFindings,
    caretFindings,
    caretOpen,
    closed,
    hoveredIds,
    manualRange,
    readOnly,
  ]);

  const isHoverMode = !caretOpen && hoveredFindings.length > 0;
  const findings = caretOpen ? caretFindings : hoveredFindings;
  const primary = findings[0];
  const primaryId = primary?.id;
  const liveHoverStateRef = React.useRef({
    hoveredIds,
    isHoverMode,
  });

  React.useLayoutEffect(() => {
    liveHoverStateRef.current = { hoveredIds, isHoverMode };
  }, [hoveredIds, isHoverMode]);

  const locked = useEditorSelector(
    (current) => {
      if (primaryId === undefined) return false;
      const range = current.plugin(BaseLintPlugin).api.range(primaryId);
      const lock = current.plugin(BaseLockPlugin);

      return Boolean(lock.installed && range && lock.read.isLocked(range));
    },
    { equalityFn: Object.is }
  );

  React.useEffect(() => {
    const editable = editableElement ?? editableRef.current;

    if (!editable || readOnly) return undefined;

    const resolveSpanFindings = (span: HTMLElement): readonly string[] => {
      const spanRange = document.createRange();

      if (span.firstChild?.nodeType === Node.TEXT_NODE) {
        spanRange.setStart(span.firstChild, 0);
        spanRange.setEnd(
          span.firstChild,
          span.firstChild.textContent?.length ?? 0
        );
      } else {
        spanRange.selectNodeContents(span);
      }

      const matched: LintFinding[] = [];

      for (const finding of lint.api.findings()) {
        const range = lint.api.range(finding.id);
        const findingDom = range && editor.api.dom.resolveDOMRange(range);

        if (!findingDom) continue;
        if (
          findingDom.compareBoundaryPoints(
            globalThis.Range.START_TO_END,
            spanRange
          ) > 0 &&
          findingDom.compareBoundaryPoints(
            globalThis.Range.END_TO_START,
            spanRange
          ) < 0
        ) {
          matched.push(finding);
        }
      }

      matched.sort(
        (a, b) => SEVERITY_ORDER[b.severity] - SEVERITY_ORDER[a.severity]
      );

      return matched.map((finding) => finding.id);
    };

    const view = editable.ownerDocument.defaultView ?? window;
    let holdingHoverClick = false;
    let handoffFrame = 0;

    const cancelHandoff = () => {
      holdingHoverClick = false;
      if (handoffFrame !== 0) {
        view.cancelAnimationFrame(handoffFrame);
        handoffFrame = 0;
      }
    };

    const resetHover = () => {
      cancelHandoff();
      clearTimer(hoverTimerRef, hoverTimerKindRef);
      hoveredSpanRef.current = null;
      setHoveredIds(null);
    };

    const queueClose = () => {
      restartTimer(
        hoverTimerRef,
        hoverTimerKindRef,
        'close',
        HOVER_CLOSE_DELAY_MS,
        () => {
          hoveredSpanRef.current = null;
          setHoveredIds(null);
        }
      );
    };

    const onPointerDown = (event: PointerEvent) => {
      cancelHandoff();
      clearTimer(hoverTimerRef, hoverTimerKindRef);

      const target = event.target instanceof HTMLElement ? event.target : null;
      const span = target?.closest<HTMLElement>('[data-lint-severity]') ?? null;
      const activeHoveredIds = liveHoverStateRef.current.hoveredIds;

      if (
        event.pointerType === 'touch' ||
        event.button !== 0 ||
        !span ||
        !editable.contains(span) ||
        activeHoveredIds === null
      ) {
        resetHover();
        return;
      }

      const matchesHovered = resolveSpanFindings(span).some((id) =>
        activeHoveredIds.includes(id)
      );

      if (!matchesHovered) {
        resetHover();
        return;
      }

      // Hold hover state through pointerdown -> focus -> selectionchange so
      // clicking a hovered finding hands off to caret mode without unmounting.
      holdingHoverClick = true;
    };

    const onPointerEnd = () => {
      if (!holdingHoverClick) return;
      holdingHoverClick = false;
      handoffFrame = view.requestAnimationFrame(() => {
        handoffFrame = 0;
        resetHover();
      });
    };

    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      const span = target?.closest<HTMLElement>('[data-lint-severity]') ?? null;

      if (!span || !editable.contains(span)) {
        if (hoveredSpanRef.current !== null) {
          hoveredSpanRef.current = null;
          queueClose();
        }
        return;
      }

      if (span === hoveredSpanRef.current) {
        if (hoverTimerKindRef.current === 'close') {
          clearTimer(hoverTimerRef, hoverTimerKindRef);
        }
        return;
      }

      hoveredSpanRef.current = span;
      restartTimer(
        hoverTimerRef,
        hoverTimerKindRef,
        'open',
        HOVER_OPEN_DELAY_MS,
        () => {
          if (!span.isConnected) return;
          const ids = resolveSpanFindings(span);

          setHoveredIds(ids.length > 0 ? ids : null);
        }
      );
    };

    const onPointerLeave = () => {
      hoveredSpanRef.current = null;
      queueClose();
    };

    const offCommit = editor.subscribeCommit((commit) => {
      if (
        commit.changed.has('document') ||
        (!holdingHoverClick && lint.api.at().length > 0)
      ) {
        resetHover();
        return;
      }
      const selection = editor.read.selection();
      if (
        selection !== null &&
        RangeApi.isRange(selection) &&
        !RangeApi.isCollapsed(selection)
      ) {
        resetHover();
      }
    });

    editable.addEventListener('pointerdown', onPointerDown);
    editable.addEventListener('pointermove', onPointerMove);
    editable.addEventListener('pointerleave', onPointerLeave);
    view.addEventListener('pointerup', onPointerEnd, true);
    view.addEventListener('pointercancel', onPointerEnd, true);

    return () => {
      offCommit();
      editable.removeEventListener('pointerdown', onPointerDown);
      editable.removeEventListener('pointermove', onPointerMove);
      editable.removeEventListener('pointerleave', onPointerLeave);
      view.removeEventListener('pointerup', onPointerEnd, true);
      view.removeEventListener('pointercancel', onPointerEnd, true);
      resetHover();
    };
  }, [editableElement, editableRef, editor, lint, readOnly]);

  React.useEffect(() => {
    if (!isHoverMode) return undefined;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      dismissHover();
    };

    document.addEventListener('keydown', onKeyDown);

    return () => document.removeEventListener('keydown', onKeyDown);
  }, [dismissHover, isHoverMode]);

  React.useEffect(() => {
    if (!closed) return undefined;

    const reconcileEdited = (current: ReturnType<typeof lint.api.at>) => {
      if (current.length === 0) {
        setClosed(null);
        return;
      }
      if (current.some((finding) => finding.id === closed.id)) return;
      if (lint.api.range(closed.id) === null) {
        const sameRule = current.find(
          (finding) => finding.ruleId === closed.ruleId
        );

        setClosed(
          sameRule ? { id: sameRule.id, ruleId: sameRule.ruleId } : null
        );
        return;
      }
      setClosed(null);
    };
    const onStore = () => reconcileEdited(lint.api.at());
    const onCommit = (
      commit: Readonly<{
        changed: Readonly<{ has: (kind: 'document') => boolean }>;
      }>
    ) => {
      const current = lint.api.at();

      if (current.length === 0) {
        setClosed(null);
        return;
      }
      if (commit.changed.has('document')) {
        reconcileEdited(current);
        return;
      }
      if (current[0].id !== closed.id) {
        setClosed(null);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'F8') setClosed(null);
    };
    const onFocusOut = () => {
      dismissHover();
      setClosed(null);
    };
    const editable = editableElement ?? editableRef.current;
    const offStore = lint.store.subscribe(onStore);
    const offCommit = editor.subscribeCommit(onCommit);

    editable?.addEventListener('keydown', onKeyDown);
    editable?.addEventListener('focusout', onFocusOut);

    return () => {
      offStore();
      offCommit();
      editable?.removeEventListener('keydown', onKeyDown);
      editable?.removeEventListener('focusout', onFocusOut);
    };
  }, [closed, dismissHover, editableElement, editableRef, editor, lint]);

  const isOpen = primary !== undefined && (caretOpen || isHoverMode);

  useYieldFloatingToolbar(caretOpen, {
    dismissOnClose: matchesFinding,
    mode: 'desktop',
  });

  React.useEffect(() => {
    if (!isOpen) return undefined;

    return editor.subscribeCommit((commit) => {
      if (commit.changed.has('document')) {
        setLayoutTick((tick) => tick + 1);
      }
    });
  }, [editor, isOpen]);

  const measure = React.useMemo(
    () =>
      !isOpen || primaryId === undefined
        ? null
        : () => {
            void layoutTick;
            void version;
            const range = lint.api.range(primaryId);
            const domRange = range && editor.api.dom.resolveDOMRange(range);

            if (domRange) {
              const rects = Array.from(domRange.getClientRects()).filter(
                (rect) => rect.width > 0 && rect.height > 0
              );

              if (rects.length > 0) return rects;

              const bounding = domRange.getBoundingClientRect();

              if (bounding.width > 0 && bounding.height > 0) {
                return [bounding];
              }
            }

            if (liveHoverStateRef.current.isHoverMode) return [];

            const selection = editor.read.selection();
            const caretUntilPainted =
              selection && editor.api.dom.resolveDOMRange(selection);

            return caretUntilPainted
              ? [caretUntilPainted.getBoundingClientRect()]
              : [];
          },
    [editor, isOpen, layoutTick, lint, primaryId, version]
  );
  const { anchor, hidden } = useVisibleAnchor({ editableRef, measure });

  if (!isOpen || !primary) return null;

  return (
    <FloatingPopover
      isInside={(target) => Boolean(editableRef.current?.contains(target))}
      onOpenChange={() => undefined}
      open
    >
      <FloatingPopoverAnchor element={anchor} />
      <FloatingPopoverContent
        align="start"
        anchorHidden={hidden}
        boundary={editableElement}
        className="flex w-auto max-w-80 flex-col gap-2 divide-y p-3"
        data-mode={isHoverMode ? 'hover' : 'caret'}
        data-severity={primary.severity}
        data-slot="lint-popover"
        onEscapeKeyDown={() => {
          dismissHover();
          if (!isHoverMode) {
            setClosed({ id: primary.id, ruleId: primary.ruleId });
          }
        }}
        onFinalFocus={(event) => event.preventDefault()}
        onInitialFocus={(event) => event.preventDefault()}
        onMouseDown={(event) => event.preventDefault()}
        onPointerEnter={isHoverMode ? cancelHoverClose : undefined}
        onPointerLeave={isHoverMode ? scheduleHoverClose : undefined}
        side="bottom"
      >
        {findings.map((finding, findingIndex) => {
          const primaryFix = finding.fixes[0];
          const beforeText = finding.text.trim();
          const afterText = primaryFix?.text.trim() ?? '';
          const showDiff =
            primaryFix !== undefined &&
            beforeText.length > 0 &&
            beforeText !== afterText;

          return (
            <div
              className={
                findingIndex > 0
                  ? 'flex flex-col gap-2 pt-2'
                  : 'flex flex-col gap-2'
              }
              data-finding-severity={finding.severity}
              key={finding.id}
            >
              <div className="flex items-start gap-2">
                <span
                  aria-hidden="true"
                  className={`mt-1.5 size-2 shrink-0 rounded-full ${SEVERITY_DOT[finding.severity]}`}
                />
                <p className="text-sm">{finding.message}</p>
              </div>
              {showDiff && (
                <div
                  className="flex flex-wrap items-center gap-1.5 rounded bg-muted/60 px-2 py-1 text-xs"
                  data-slot="lint-diff-preview"
                >
                  <span className="text-muted-foreground line-through">
                    {beforeText}
                  </span>
                  {afterText.length > 0 && (
                    <>
                      <span
                        aria-hidden="true"
                        className="text-muted-foreground"
                      >
                        →
                      </span>
                      <span className="font-medium text-foreground">
                        {afterText}
                      </span>
                    </>
                  )}
                </div>
              )}
              <div className="flex flex-wrap gap-1">
                {!locked &&
                  finding.fixes.map((fix, index) => (
                    <Button
                      key={`${finding.id}:${fix.label ?? ''}:${fix.text}`}
                      onClick={() => {
                        lint.update.fix(finding.id, index);
                        if (isHoverMode) closeHover();
                      }}
                      size="sm"
                      title={
                        !isHoverMode && findingIndex === 0 && index === 0
                          ? 'Apply fix (Alt+Enter)'
                          : undefined
                      }
                      variant={index === 0 ? 'default' : 'secondary'}
                    >
                      {fix.label ??
                        (fix.text.trim() === '' ? 'Remove' : fix.text)}
                    </Button>
                  ))}
                {!locked && finding.fixes.length > 0 && (
                  <Button
                    onClick={() => {
                      if (lint.update.fix(finding.id)) {
                        if (isHoverMode) closeHover();
                        lint.update.move(1);
                        editor.api.dom.focus();
                      }
                    }}
                    size="sm"
                    variant="ghost"
                  >
                    Fix and next
                  </Button>
                )}
                {nonDismissableRuleIds?.has(finding.ruleId) ? (
                  <span
                    className="inline-flex items-center rounded bg-destructive/10 px-2 py-1 text-xs font-medium text-destructive"
                    data-slot="lint-required-badge"
                  >
                    Required
                  </span>
                ) : (
                  <Button
                    onClick={() => {
                      lint.api.dismiss(finding.id);
                      if (isHoverMode) closeHover();
                    }}
                    size="sm"
                    variant="ghost"
                  >
                    Dismiss
                  </Button>
                )}
              </div>
            </div>
          );
        })}
      </FloatingPopoverContent>
    </FloatingPopover>
  );
}

export const LintKit = [
  toReactPlugin(BaseLintPlugin).configure({
    initialState: { rules: [fillerWords, commaSpacing] },
    decorate: {
      attributes: {
        className:
          'underline decoration-wavy decoration-from-font underline-offset-4 data-[lint-severity=error]:decoration-destructive data-[lint-severity=info]:decoration-sky-600 dark:data-[lint-severity=info]:decoration-sky-400 data-[lint-severity=warning]:decoration-amber-600 dark:data-[lint-severity=warning]:decoration-amber-400',
      },
    },
    shortcuts: {
      fix: {
        keys: 'alt+enter',
        handler: ({ editor }) => applyPrimaryLintFix(editor),
      },
      next: {
        keys: 'f8',
        handler: ({ editor }) => {
          editor.plugin(BaseLintPlugin).update.move(1);
        },
      },
      previous: {
        keys: 'shift+f8',
        handler: ({ editor }) => {
          editor.plugin(BaseLintPlugin).update.move(-1);
        },
      },
    },
    slots: { afterEditable: LintPopover },
  }),
] as const;
