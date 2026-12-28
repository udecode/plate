'use client';

import { cn } from 'cn';
import { HighlighterIcon } from 'lucide-react';
import {
  CodeBlockPlugin,
  HeadingPlugin,
  type DecorationAttributes,
  definePlugin,
  type Descendant,
  type Editor,
  type ElementNode,
  type MarkDecoration,
  type Path,
  type Point,
  type Range,
  isElementNode,
  isRange,
  isTextNode,
  pathEquals,
  pathIsDescendant,
  pointIsAfter,
  rangeEnd,
  rangeEquals,
  rangeIsCollapsed,
  rangeStart,
  childrenGet,
  focusEditor,
  nodesIsContent,
  resolveDOMRange,
  scrollEditorIntoView,
  selectionGet,
  selectionSet,
  decorationFacet,
  lifecycleFacet,
  pluginStoreFacet,
  provide,
  getPluginStore,
  hasPlugin,
  pluginElementType,
  type Commit,
  slotFacet,
  keymap,
} from 'platejs';
import {
  applyDiagnosticActions,
  type Diagnostic,
  type DiagnosticAction,
  type DiagnosticStore,
} from 'platejs/labs/diagnostics';
import {
  LintPlugin,
  type LintFinding,
  type LintRule,
  lintMove,
  lintRange,
  lintAt,
  lintDismiss,
  lintFindings,
  lintFix,
} from 'platejs/labs/lint';
import { LockPlugin, isLocked } from 'platejs/lock';
import {
  type EditableSiblingProps,
  useEditor,
  useEditorEditableElement,
  useEditorFocused,
  useEditorReadOnly,
  useEditorSelector,
  usePluginStore,
  withReactExtensions,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  FloatingPopover,
  FloatingPopoverAnchor,
  FloatingPopoverContent,
  FloatingPopoverTrigger,
} from '@/registry/components/editor/floating-popover';
import { useYieldFloatingToolbar } from '@/registry/components/editor/toolbar-overlay';
import { useVisibleAnchor } from '@/registry/hooks/use-visible-anchor';

export const isProse = (editor: Editor, block: ElementNode) =>
  !hasPlugin(editor, CodeBlockPlugin) ||
  block.type !== pluginElementType(editor, CodeBlockPlugin);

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
  const primary = lintAt(editor)[0];

  if (!primary || primary.fixes.length === 0) return false;

  return Boolean(lintFix(editor, primary.id));
}

/** Apply every fixable lint finding in one atomic, single-undo transaction. */
export function fixAllLintFindings(
  editor: Editor,
  findings?: readonly LintFinding[]
): number {
  const targets = (findings ?? lintFindings(editor)).filter(
    (finding) => finding.fixes.length > 0
  );

  if (targets.length === 0) return 0;

  const byId = new Map<string, Diagnostic>();
  for (const finding of targets) {
    const range = lintRange(editor, finding.id);
    if (!range) continue;
    const actions: DiagnosticAction[] = finding.fixes.map((fix, idx) =>
      Object.freeze({
        edit: Object.freeze({
          kind: 'replace-text' as const,
          text: fix.text,
        }),
        id: `${finding.id}:fix:${idx}`,
        isPreferred: idx === 0,
        kind: 'quickfix' as const,
        title: fix.label ?? fix.text,
      })
    );
    byId.set(
      finding.id,
      Object.freeze({
        actions: Object.freeze(actions),
        code: finding.ruleId,
        docId: editor.id,
        hasLazyActions: false,
        id: finding.id,
        message: finding.message,
        owner: 'lint',
        severity: finding.severity,
        source: 'lint',
        target: Object.freeze({
          kind: 'range' as const,
          range,
        }),
      })
    );
  }

  return applyDiagnosticActions(
    editor,
    targets.map((finding) => ({ diagnosticId: finding.id })),
    {
      store: {
        get: (id: string) => byId.get(id),
      } as unknown as DiagnosticStore,
    }
  ).appliedCount;
}

/** Findings in document order, read again whenever the list changes. */
export function useLintFindings() {
  const editor = useEditor();
  const getSnapshot = React.useCallback(() => lintFindings(editor), [editor]);

  return React.useSyncExternalStore(
    getPluginStore(editor, LintPlugin).subscribe,
    getSnapshot,
    getSnapshot
  );
}

/** Findings under the selection focus, ordered by severity descending. */
export function useLintFindingsAt() {
  const editor = useEditor();
  const lintStore = getPluginStore(editor, LintPlugin);
  const subscribe = React.useCallback(
    (onChange: () => void) => {
      const offStore = lintStore.subscribe(onChange);
      const offCommit = editor.subscribeCommit(onChange);

      return () => {
        offStore();
        offCommit();
      };
    },
    [editor, lintStore]
  );
  const getSnapshot = React.useCallback(() => lintAt(editor), [editor]);

  return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function LintPopover({
  editableRef,
  nonDismissableRuleIds,
}: EditableSiblingProps &
  Readonly<{ nonDismissableRuleIds?: ReadonlySet<string> }>) {
  const editor = useEditor();
  const lintStore = getPluginStore(editor, LintPlugin);
  const caretFindings = useLintFindingsAt();
  const allFindings = useLintFindings();
  const version = usePluginStore(LintPlugin, 'version');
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
      const selection = selectionGet(current);
      const currentFindings = lintAt(current);
      const expanded =
        selection !== null &&
        isRange(selection) &&
        !rangeIsCollapsed(selection);
      const matched =
        expanded &&
        currentFindings.some((item) => {
          const itemRange = lintRange(current, item.id);

          return itemRange !== null && rangeEquals(selection, itemRange);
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
      const range = lintRange(current, primaryId);
      return Boolean(
        hasPlugin(current, LockPlugin) && range && isLocked(current, range)
      );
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

      for (const finding of lintFindings(editor)) {
        const range = lintRange(editor, finding.id);
        const findingDom = range && resolveDOMRange(editor, range);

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
        (!holdingHoverClick && lintAt(editor).length > 0)
      ) {
        resetHover();
        return;
      }
      const selection = selectionGet(editor);
      if (
        selection !== null &&
        isRange(selection) &&
        !rangeIsCollapsed(selection)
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
  }, [editableElement, editableRef, editor, readOnly]);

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

    const reconcileEdited = (current: readonly LintFinding[]) => {
      if (current.length === 0) {
        setClosed(null);
        return;
      }
      if (current.some((finding) => finding.id === closed.id)) return;
      if (lintRange(editor, closed.id) === null) {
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
    const onStore = () => reconcileEdited(lintAt(editor));
    const onCommit = (
      commit: Readonly<{
        changed: Readonly<{ has: (kind: 'document') => boolean }>;
      }>
    ) => {
      const current = lintAt(editor);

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
    const offStore = lintStore.subscribe(onStore);
    const offCommit = editor.subscribeCommit(onCommit);

    editable?.addEventListener('keydown', onKeyDown);
    editable?.addEventListener('focusout', onFocusOut);

    return () => {
      offStore();
      offCommit();
      editable?.removeEventListener('keydown', onKeyDown);
      editable?.removeEventListener('focusout', onFocusOut);
    };
  }, [closed, dismissHover, editableElement, editableRef, editor, lintStore]);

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
            const range = lintRange(editor, primaryId);
            const domRange = range && resolveDOMRange(editor, range);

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

            const selection = selectionGet(editor);
            const caretUntilPainted =
              selection && resolveDOMRange(editor, selection);

            return caretUntilPainted
              ? [caretUntilPainted.getBoundingClientRect()]
              : [];
          },
    [editor, isOpen, layoutTick, primaryId, version]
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
              <div
                className={cn(
                  'flex items-center gap-1',
                  finding.fixes.length > 1 ? 'flex-wrap' : 'flex-nowrap'
                )}
              >
                {!locked &&
                  finding.fixes.map((fix, index) => {
                    const fixText = fix.text.trim();
                    const defaultLabel =
                      showDiff && finding.fixes.length === 1
                        ? 'Fix'
                        : fixText === ''
                          ? 'Remove'
                          : fix.text;
                    const buttonLabel =
                      fix.label &&
                      !(
                        showDiff &&
                        finding.fixes.length === 1 &&
                        fix.label.trim() === afterText
                      )
                        ? fix.label
                        : defaultLabel;

                    return (
                      <Button
                        className="shrink-0 whitespace-nowrap"
                        key={`${finding.id}:${fix.label ?? ''}:${fix.text}`}
                        onClick={() => {
                          lintFix(editor, finding.id, index);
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
                        {buttonLabel}
                      </Button>
                    );
                  })}
                {!locked && finding.fixes.length > 0 && (
                  <Button
                    className="shrink-0 whitespace-nowrap"
                    onClick={() => {
                      if (lintFix(editor, finding.id)) {
                        if (isHoverMode) closeHover();
                        lintMove(editor, 1);
                        focusEditor(editor);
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
                    className="inline-flex shrink-0 items-center rounded bg-destructive/10 px-2 py-1 text-xs font-medium text-destructive"
                    data-slot="lint-required-badge"
                  >
                    Required
                  </span>
                ) : (
                  <Button
                    className="shrink-0 whitespace-nowrap"
                    onClick={() => {
                      lintDismiss(editor, finding.id);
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

export type SentenceLensMode = 'length' | 'off' | 'roles';

export type SentenceLengthBucket = '1-3' | '4-6' | '7-9' | '10-12' | '12+';

export type SentenceRolePresetId = 'editorial' | 'enterprise';

export type EditorialSentenceRole =
  | 'claim'
  | 'concession'
  | 'evidence'
  | 'example'
  | 'framing'
  | 'opinion'
  | 'qualification'
  | 'speculation';

export type EnterpriseSentenceRole =
  | 'cited-fact'
  | 'obligation'
  | 'qualification'
  | 'unsubstantiated-claim';

export type SentenceRoleId = EditorialSentenceRole | EnterpriseSentenceRole;

export type SentenceSegment = Readonly<{
  end: number;
  start: number;
  text: string;
  words: number;
}>;

export type SentenceRoleScore = Readonly<{
  id: SentenceRoleId;
  label: string;
  probability: number;
}>;

export type SentenceLensItem = Readonly<{
  bucket: SentenceLengthBucket;
  id: string;
  primaryRole?: SentenceRoleId;
  rolePreset?: SentenceRolePresetId;
  scores?: readonly SentenceRoleScore[];
  sentenceKey: string;
  text: string;
  words: number;
}>;

export type SentenceLengthBucketStat = Readonly<{
  bucket: SentenceLengthBucket;
  count: number;
  label: string;
  percentage: number;
  segments: number;
}>;

export type SentenceLengthSuggestion = Readonly<{
  bucket: SentenceLengthBucket;
  kind: 'add' | 'remove';
  message: string;
}>;

export type SentenceLengthReport = Readonly<{
  buckets: readonly SentenceLengthBucketStat[];
  histogram: ReadonlyArray<SentenceLengthBucket | null>;
  suggestions: readonly SentenceLengthSuggestion[];
  total: number;
}>;

export type SentenceRoleSummaryItem = Readonly<{
  count: number;
  id: SentenceRoleId;
  label: string;
  percentage: number;
}>;

export type SentenceRoleInputScore = Readonly<{
  id: SentenceRoleId;
  probability: number;
}>;

export type SentenceRoleClassifier = (
  sentences: readonly SentenceSegment[],
  context: Readonly<{
    block: ElementNode;
    editor: Editor;
    preset: SentenceRolePresetId;
    signal: AbortSignal;
  }>
) =>
  | ReadonlyArray<readonly SentenceRoleInputScore[]>
  | PromiseLike<ReadonlyArray<readonly SentenceRoleInputScore[]>>;

export type SentenceLensPluginState = Readonly<{
  active: boolean;
  classifier: SentenceRoleClassifier | null;
  mode: SentenceLensMode;
  rolePreset: SentenceRolePresetId;
  version: number;
}>;

export const SENTENCE_LENS_OWNER = 'sentence-lens';

export const SENTENCE_LENGTH_BUCKETS: readonly SentenceLengthBucket[] =
  Object.freeze(['1-3', '4-6', '7-9', '10-12', '12+']);

const SENTENCE_HISTOGRAM_SEGMENTS = 20;

const BUCKET_META: Readonly<
  Record<
    SentenceLengthBucket,
    Readonly<{
      dotClass: string;
      highlightClass: string;
      label: string;
      pillClass: string;
      shortLabel: string;
    }>
  >
> = {
  '1-3': {
    dotClass: 'bg-emerald-500/80 dark:bg-emerald-400/80',
    highlightClass: 'rounded-[3px] bg-emerald-200/65 dark:bg-emerald-500/25',
    label: '1-3 words',
    pillClass: 'bg-emerald-400/85 dark:bg-emerald-400/70',
    shortLabel: '1-3',
  },
  '4-6': {
    dotClass: 'bg-violet-500/80 dark:bg-violet-400/80',
    highlightClass: 'rounded-[3px] bg-violet-200/65 dark:bg-violet-500/25',
    label: '4-6 words',
    pillClass: 'bg-violet-400/85 dark:bg-violet-400/70',
    shortLabel: '4-6',
  },
  '7-9': {
    dotClass: 'bg-amber-500/80 dark:bg-amber-400/80',
    highlightClass: 'rounded-[3px] bg-amber-200/65 dark:bg-amber-500/25',
    label: '7-9 words',
    pillClass: 'bg-amber-400/85 dark:bg-amber-400/70',
    shortLabel: '7-9',
  },
  '10-12': {
    dotClass: 'bg-sky-500/80 dark:bg-sky-400/80',
    highlightClass: 'rounded-[3px] bg-sky-200/65 dark:bg-sky-500/25',
    label: '10-12 words',
    pillClass: 'bg-sky-400/85 dark:bg-sky-400/70',
    shortLabel: '10-12',
  },
  '12+': {
    dotClass: 'bg-rose-500/80 dark:bg-rose-400/80',
    highlightClass: 'rounded-[3px] bg-rose-200/65 dark:bg-rose-500/25',
    label: '13+ words',
    pillClass: 'bg-rose-400/85 dark:bg-rose-400/70',
    shortLabel: '13+',
  },
};

type SentenceRoleSpec = Readonly<{
  barClass: string;
  dotClass: string;
  highlightClass: string;
  id: SentenceRoleId;
  label: string;
}>;

const ROLE_SPECS: Readonly<Record<SentenceRoleId, SentenceRoleSpec>> = {
  'cited-fact': {
    barClass: 'bg-emerald-500/80 dark:bg-emerald-400/80',
    dotClass: 'bg-emerald-500/80 dark:bg-emerald-400/80',
    highlightClass: 'rounded-[3px] bg-emerald-200/60 dark:bg-emerald-500/22',
    id: 'cited-fact',
    label: 'Cited Fact',
  },
  claim: {
    barClass: 'bg-sky-500/80 dark:bg-sky-400/80',
    dotClass: 'bg-sky-500/80 dark:bg-sky-400/80',
    highlightClass: 'rounded-[3px] bg-sky-200/60 dark:bg-sky-500/22',
    id: 'claim',
    label: 'Claim',
  },
  concession: {
    barClass: 'bg-orange-500/80 dark:bg-orange-400/80',
    dotClass: 'bg-orange-500/80 dark:bg-orange-400/80',
    highlightClass: 'rounded-[3px] bg-orange-200/60 dark:bg-orange-500/22',
    id: 'concession',
    label: 'Concession',
  },
  evidence: {
    barClass: 'bg-emerald-500/80 dark:bg-emerald-400/80',
    dotClass: 'bg-emerald-500/80 dark:bg-emerald-400/80',
    highlightClass: 'rounded-[3px] bg-emerald-200/60 dark:bg-emerald-500/22',
    id: 'evidence',
    label: 'Evidence',
  },
  example: {
    barClass: 'bg-amber-500/80 dark:bg-amber-400/80',
    dotClass: 'bg-amber-500/80 dark:bg-amber-400/80',
    highlightClass: 'rounded-[3px] bg-amber-200/60 dark:bg-amber-500/22',
    id: 'example',
    label: 'Example',
  },
  framing: {
    barClass: 'bg-indigo-500/75 dark:bg-indigo-400/80',
    dotClass: 'bg-indigo-500/75 dark:bg-indigo-400/80',
    highlightClass: 'rounded-[3px] bg-indigo-200/55 dark:bg-indigo-500/22',
    id: 'framing',
    label: 'Framing',
  },
  obligation: {
    barClass: 'bg-amber-500/80 dark:bg-amber-400/80',
    dotClass: 'bg-amber-500/80 dark:bg-amber-400/80',
    highlightClass: 'rounded-[3px] bg-amber-200/60 dark:bg-amber-500/22',
    id: 'obligation',
    label: 'Obligation',
  },
  opinion: {
    barClass: 'bg-violet-500/80 dark:bg-violet-400/80',
    dotClass: 'bg-violet-500/80 dark:bg-violet-400/80',
    highlightClass: 'rounded-[3px] bg-violet-200/60 dark:bg-violet-500/22',
    id: 'opinion',
    label: 'Opinion',
  },
  qualification: {
    barClass: 'bg-cyan-500/80 dark:bg-cyan-400/80',
    dotClass: 'bg-cyan-500/80 dark:bg-cyan-400/80',
    highlightClass: 'rounded-[3px] bg-cyan-200/60 dark:bg-cyan-500/22',
    id: 'qualification',
    label: 'Qualification',
  },
  speculation: {
    barClass: 'bg-rose-500/80 dark:bg-rose-400/80',
    dotClass: 'bg-rose-500/80 dark:bg-rose-400/80',
    highlightClass: 'rounded-[3px] bg-rose-200/60 dark:bg-rose-500/22',
    id: 'speculation',
    label: 'Speculation',
  },
  'unsubstantiated-claim': {
    barClass: 'bg-rose-500/80 dark:bg-rose-400/80',
    dotClass: 'bg-rose-500/80 dark:bg-rose-400/80',
    highlightClass: 'rounded-[3px] bg-rose-200/60 dark:bg-rose-500/22',
    id: 'unsubstantiated-claim',
    label: 'Unsubstantiated Claim',
  },
};

export const SENTENCE_ROLE_PRESETS: Readonly<
  Record<
    SentenceRolePresetId,
    Readonly<{
      label: string;
      roles: readonly SentenceRoleId[];
    }>
  >
> = Object.freeze({
  editorial: Object.freeze({
    label: 'Editorial',
    roles: Object.freeze([
      'claim',
      'opinion',
      'evidence',
      'example',
      'qualification',
      'speculation',
      'concession',
      'framing',
    ] as const),
  }),
  enterprise: Object.freeze({
    label: 'Enterprise',
    roles: Object.freeze([
      'unsubstantiated-claim',
      'cited-fact',
      'obligation',
      'qualification',
    ] as const),
  }),
});

const ABBREVIATIONS = new Set([
  'apr',
  'aug',
  'dec',
  'dr',
  'e.g',
  'etc',
  'feb',
  'fig',
  'i.e',
  'inc',
  'jan',
  'jr',
  'ltd',
  'mar',
  'mr',
  'mrs',
  'ms',
  'no',
  'nov',
  'oct',
  'prof',
  'sep',
  'sept',
  'sr',
  'st',
  'u.k',
  'u.s',
  'vs',
]);

const CLOSING_PUNCTUATION = new Set(['"', "'", ')', ']', '\u2019', '\u201D']);
const WORD_PATTERN = /[\p{L}\p{N}]+(?:[.'\u2019\-/][\p{L}\p{N}]+)*/gu;

const countSentenceWords = (text: string): number => {
  let count = 0;

  for (const _match of text.matchAll(WORD_PATTERN)) {
    count += 1;
  }
  for (const char of text) {
    if (char === '\uFFFC') count += 1;
  }

  return count;
};

const isAbbreviationBoundary = (text: string, dotIndex: number): boolean => {
  let start = dotIndex - 1;

  while (start >= 0 && /[A-Za-z.]/.test(text[start])) {
    start -= 1;
  }
  const token = text.slice(start + 1, dotIndex).toLowerCase();

  return token.length === 1 || ABBREVIATIONS.has(token);
};

/** Segment a prose block into trimmed sentence spans with exact UTF-16 offsets and word counts. */
export function segmentSentences(text: string): SentenceSegment[] {
  const segments: SentenceSegment[] = [];
  const { length } = text;

  const pushSlice = (rawStart: number, rawEnd: number) => {
    let start = rawStart;
    let end = rawEnd;

    while (start < end && /\s/.test(text[start])) start += 1;
    while (end > start && /\s/.test(text[end - 1])) end -= 1;
    if (start >= end) return;

    const slice = text.slice(start, end);
    const words = countSentenceWords(slice);

    if (words === 0) return;
    segments.push({ end, start, text: slice, words });
  };

  let chunkStart = 0;
  let index = 0;

  while (index < length) {
    const char = text[index];

    if (char === '\n') {
      pushSlice(chunkStart, index);
      index += 1;
      chunkStart = index;
      continue;
    }

    const isCjkTerminator =
      char === '\u3002' || char === '\uFF01' || char === '\uFF1F';
    const isAsciiTerminator = char === '.' || char === '!' || char === '?';

    if (!isAsciiTerminator && !isCjkTerminator) {
      index += 1;
      continue;
    }

    if (char === '.') {
      const prev = index > 0 ? text[index - 1] : '';
      const next = index + 1 < length ? text[index + 1] : '';

      // Keep decimals, versions, domains, and emails intact.
      if (/\d/.test(prev) && /\d/.test(next)) {
        index += 1;
        continue;
      }
      if (/[\p{L}\p{N}]/u.test(next)) {
        index += 1;
        continue;
      }
      if (
        next !== '.' &&
        isAbbreviationBoundary(text, index) &&
        index + 1 < length
      ) {
        index += 1;
        continue;
      }
    }

    let end = index + 1;

    while (
      end < length &&
      (text[end] === '.' || text[end] === '!' || text[end] === '?')
    ) {
      end += 1;
    }
    while (end < length && CLOSING_PUNCTUATION.has(text[end])) {
      end += 1;
    }

    if (isCjkTerminator || end === length || /\s/.test(text[end])) {
      pushSlice(chunkStart, end);
      index = end;
      chunkStart = end;
      continue;
    }

    index = end;
  }

  if (chunkStart < length) {
    pushSlice(chunkStart, length);
  }

  return segments;
}

/** Map a sentence word count to one of the five Gary Provost rhythm buckets. */
export function getSentenceLengthBucket(words: number): SentenceLengthBucket {
  if (words <= 3) return '1-3';
  if (words <= 6) return '4-6';
  if (words <= 9) return '7-9';
  if (words <= 12) return '10-12';

  return '12+';
}

const allocateIntegerShares = (
  counts: readonly number[],
  totalSlots: number,
  ensurePositive: boolean
): number[] => {
  const sum = counts.reduce((acc, value) => acc + value, 0);

  if (sum === 0) return counts.map(() => 0);

  const floors = counts.map((count) => Math.floor((count * totalSlots) / sum));
  const remainders = counts.map((count) => (count * totalSlots) % sum);

  if (ensurePositive) {
    const activeCount = counts.filter((count) => count > 0).length;

    if (activeCount <= totalSlots) {
      for (let index = 0; index < counts.length; index += 1) {
        if (counts[index] > 0 && floors[index] === 0) {
          floors[index] = 1;
        }
      }
    }
  }

  let remainder = totalSlots - floors.reduce((acc, value) => acc + value, 0);

  if (remainder > 0) {
    const order = counts
      .map((count, index) => ({
        count,
        fraction: remainders[index],
        index,
      }))
      .sort((a, b) => b.fraction - a.fraction || b.count - a.count);

    for (const item of order) {
      if (remainder <= 0) break;
      if (item.count === 0) continue;
      floors[item.index] += 1;
      remainder -= 1;
    }
  } else if (remainder < 0) {
    const order = counts
      .map((count, index) => ({
        count,
        fraction: remainders[index],
        index,
      }))
      .sort((a, b) => a.fraction - b.fraction || b.count - a.count);

    for (const item of order) {
      if (remainder >= 0) break;
      if (floors[item.index] <= 1) continue;
      floors[item.index] -= 1;
      remainder += 1;
    }
  }

  return floors;
};

const TARGET_ADD_PRIORITY: readonly SentenceLengthBucket[] = [
  '10-12',
  '7-9',
  '4-6',
  '1-3',
  '12+',
];

/** Build the 5-bucket counts, exact percentages, 20-segment discrete pill histogram, and rebalance suggestions. */
export function computeSentenceLengthReport(
  sentences: ReadonlyArray<Pick<SentenceSegment, 'words'>>
): SentenceLengthReport {
  const counts = SENTENCE_LENGTH_BUCKETS.map(() => 0);

  for (const sentence of sentences) {
    const bucket = getSentenceLengthBucket(sentence.words);
    const bucketIndex = SENTENCE_LENGTH_BUCKETS.indexOf(bucket);

    counts[bucketIndex] += 1;
  }

  const total = sentences.length;
  const percentages = counts.map((count) =>
    total > 0 ? Math.round((count / total) * 100) : 0
  );
  const segments = allocateIntegerShares(
    counts,
    SENTENCE_HISTOGRAM_SEGMENTS,
    true
  );

  const buckets: SentenceLengthBucketStat[] = SENTENCE_LENGTH_BUCKETS.map(
    (bucket, index) => ({
      bucket,
      count: counts[index],
      label: BUCKET_META[bucket].label,
      percentage: percentages[index],
      segments: segments[index],
    })
  );

  const histogram: Array<SentenceLengthBucket | null> = [];

  if (total === 0) {
    for (let index = 0; index < SENTENCE_HISTOGRAM_SEGMENTS; index += 1) {
      histogram.push(null);
    }
  } else {
    for (const stat of buckets) {
      for (let index = 0; index < stat.segments; index += 1) {
        histogram.push(stat.bucket);
      }
    }
  }

  const suggestions: SentenceLengthSuggestion[] = [];

  if (total >= 2) {
    const overRepresented = buckets
      .filter(
        (stat) =>
          (stat.count >= 2 && stat.count / total >= 0.35) ||
          stat.count / total > 0.45
      )
      .sort((a, b) => b.count - a.count);

    for (const stat of overRepresented.slice(0, 2)) {
      suggestions.push({
        bucket: stat.bucket,
        kind: 'remove',
        message: `Remove some ${BUCKET_META[stat.bucket].shortLabel} word sentences`,
      });
    }

    const underRepresented = TARGET_ADD_PRIORITY.map(
      (bucket) => buckets[SENTENCE_LENGTH_BUCKETS.indexOf(bucket)]
    ).filter((stat) => stat.count === 0 || stat.count / total < 0.08);

    for (const stat of underRepresented) {
      if (suggestions.length >= 3) break;
      suggestions.push({
        bucket: stat.bucket,
        kind: 'add',
        message: `Add some ${BUCKET_META[stat.bucket].shortLabel} word sentences`,
      });
    }
  }

  return Object.freeze({
    buckets: Object.freeze(buckets),
    histogram: Object.freeze(histogram),
    suggestions: Object.freeze(suggestions),
    total,
  });
}

const countSignalMatches = (
  text: string,
  patterns: readonly RegExp[]
): number => {
  let score = 0;

  for (const pattern of patterns) {
    if (pattern.test(text)) score += 1;
  }

  return score;
};

const EDITORIAL_PATTERNS: Readonly<
  Record<EditorialSentenceRole, readonly RegExp[]>
> = {
  claim: [
    /\b(?:simplifies|cuts|reduces|improves|delivers|offers|provides|guarantees|proves|ensures|saves|enables|replaces|keeps|rebalances|holds|can export|reconcile)\b/i,
    /\b(?:always|never|every|all|only|without|in half|one click)\b/i,
  ],
  concession: [
    /\b(?:although|though|even though|while|admittedly|granted|despite|however|yet|still|nonetheless)\b/i,
  ],
  evidence: [
    /\b\d+(?:\.\d+)?%|\$\d+|\b\d+(?:,\d{3})+\b|\b(?:q[1-4]|fy\d{2,4}|\d+\/\d+|study|data|metrics|benchmark|report|recorded|closed|rebounded|saved .* hours)\b/i,
    /\b(?:according to|measured|verified|observed|cited|source|evidence|after fees)\b/i,
  ],
  example: [
    /\b(?:for example|for instance|such as|e\.g\.|like |especially|specifically|including|send an|check the|reply by)\b/i,
  ],
  framing: [
    /\?$|:$|\b(?:need help|overview|outlook|next year|in summary|to start|below|here is|consider|let's|configure|configuration)\b/i,
  ],
  opinion: [
    /\b(?:really|basically|very|actually|best|better|worse|great|simple|clean|clear|important|worth|should|believe|think|feel|prefer|easy|fast)\b/i,
  ],
  qualification: [
    /\b(?:typically|generally|mostly|usually|often|sometimes|unless|except|under|during|when|if |for scheduled|after fees|depending on|in most cases|elevated)\b/i,
  ],
  speculation: [
    /\b(?:expect|expects|might|may|could|probably|likely|unlikely|possibly|forecast|projected|predict|anticipate|will stay|next year|into the)\b/i,
  ],
};

const ENTERPRISE_PATTERNS: Readonly<
  Record<EnterpriseSentenceRole, readonly RegExp[]>
> = {
  'cited-fact': [
    /\b\d+(?:\.\d+)?%|\$\d+|\b\d+\/\d+\b|\b(?:q[1-4]|october|november|december|january|rebounded|closed|trimmed|added|yields|reported|recorded|measured|audited|shipped|released|deployed|launched|published|built|fixed|updated|migrated|completed|implemented)\b/i,
    /\b(?:source|filing|statement|table|figure|benchmark|after fees)\b/i,
  ],
  obligation: [
    /\b(?:must|shall|required|obligated|policy|plan keeps|rebalances|holds|mandates|notify|reply by|submit|disclose|retain|comply|rotate|before deploy|before sharing|before publishing)\b/i,
    /^\s*(?:keep|cap|rotate|send|connect|ensure|verify|remove|avoid)\b/i,
  ],
  qualification: [
    /\b(?:expect|expects|may|might|could|volatility|risk|subject to|except|unless|after fees|for scheduled|into the|past performance|typically|generally|elevated|when paired|for most|depends on|varies)\b/i,
  ],
  'unsubstantiated-claim': [
    /\b(?:guaranteed|risk-free|risk free|never lose|zero side effects|no side effects|clinically proven|always|proven)\b/i,
    /\b(?:best-in-class|offers|low fees|simplifies|effortless|superior|outperforms|really|basically|groundbreaking|game-changing|game changing|revolutionary|paradigm shift|cutting-edge|synergy|seamless|holistic|robust|thrilled to announce|excited to announce|delighted to announce)\b/i,
  ],
};

// Keep unsubstantiated-claim low-prior so neutral statements without hype or
// promissory signals never default to an accusatory enterprise warning.
const ENTERPRISE_PRIORS: Readonly<Record<EnterpriseSentenceRole, number>> = {
  'cited-fact': 0.28,
  obligation: 0.1,
  qualification: 0.16,
  'unsubstantiated-claim': 0.02,
};

const normalizeScores = (
  roles: readonly SentenceRoleId[],
  raw: ReadonlyArray<Readonly<{ id: SentenceRoleId; probability: number }>>
): readonly SentenceRoleScore[] => {
  const byId = new Map<SentenceRoleId, number>();

  for (const role of roles) {
    byId.set(role, 0);
  }
  for (const item of raw) {
    if (byId.has(item.id) && Number.isFinite(item.probability)) {
      byId.set(item.id, Math.max(0, item.probability));
    }
  }

  let total = 0;

  for (const value of byId.values()) total += value;

  const entries = roles.map((id) => ({
    id,
    label: ROLE_SPECS[id].label,
    probability:
      total > 0
        ? (byId.get(id) ?? 0) / total
        : Number((1 / roles.length).toFixed(4)),
  }));

  entries.sort((a, b) => b.probability - a.probability);

  return Object.freeze(entries);
};

/**
 * Deterministic 0ms multi-label sentence role scorer producing soft probability
 * distributions for the editorial or enterprise role preset.
 */
export function classifySentenceRoles(
  text: string,
  preset: SentenceRolePresetId = 'editorial'
): readonly SentenceRoleScore[] {
  const { roles } = SENTENCE_ROLE_PRESETS[preset];
  const logits = roles.map((roleId, index) => {
    const patterns =
      preset === 'enterprise'
        ? ENTERPRISE_PATTERNS[roleId as EnterpriseSentenceRole]
        : EDITORIAL_PATTERNS[roleId as EditorialSentenceRole];
    const hits = countSignalMatches(text, patterns);
    const hitWeight =
      preset === 'enterprise' && roleId === 'unsubstantiated-claim'
        ? 1.4
        : 1.15;
    const wordBonus =
      roleId === 'framing' && countSentenceWords(text) <= 6 ? 0.55 : 0;
    const basePrior =
      preset === 'enterprise'
        ? ENTERPRISE_PRIORS[roleId as EnterpriseSentenceRole]
        : index === 0
          ? 0.28
          : index === 1
            ? 0.16
            : 0.05;

    return {
      id: roleId,
      logit: basePrior + hits * hitWeight + wordBonus,
    };
  });

  const maxLogit = Math.max(...logits.map((item) => item.logit));
  const weights = logits.map((item) => ({
    id: item.id,
    probability: Math.exp((item.logit - maxLogit) / 0.85),
  }));

  return normalizeScores(roles, weights);
}

const isSentenceProseBlock = (editor: Editor, block: ElementNode): boolean => {
  if (!isProse(editor, block)) return false;
  if (
    hasPlugin(editor, HeadingPlugin) &&
    block.type === pluginElementType(editor, HeadingPlugin)
  ) {
    return false;
  }
  if (block.type === 'heading' || /^h[1-6]$/.test(block.type)) return false;

  return block.type !== 'code_line' && block.type !== 'codeLine';
};

type ProjectedSentenceLeaf = Readonly<{
  end: number;
  relativePath: Path;
  start: number;
}>;

type ProjectedSentenceBlock = Readonly<{
  leaves: readonly ProjectedSentenceLeaf[];
  text: string;
}>;

type CachedSentenceEntry = Readonly<{
  end: number;
  item: SentenceLensItem;
  start: number;
}>;

type CachedBlockSentences = Readonly<{
  classifier: SentenceRoleClassifier | null;
  entries: readonly CachedSentenceEntry[];
  mode: SentenceLensMode;
  projection: ProjectedSentenceBlock;
  rolePreset: SentenceRolePresetId;
}>;

const isInlineSubtree = (editor: Editor, node: Descendant): boolean => {
  if (isTextNode(node)) return true;
  if (!editor.state.schema.isInline(node)) return false;
  if (editor.state.schema.isVoid(node)) return true;

  return node.children.every((child) => isInlineSubtree(editor, child));
};

const isProseTextElement = (editor: Editor, block: ElementNode): boolean =>
  !editor.state.schema.isInline(block) &&
  !editor.state.schema.isVoid(block) &&
  block.children.length > 0 &&
  block.children.every((child) => isInlineSubtree(editor, child)) &&
  isSentenceProseBlock(editor, block);

const projectSentenceBlock = (
  editor: Editor,
  block: ElementNode
): ProjectedSentenceBlock => {
  const chunks: string[] = [];
  const leaves: ProjectedSentenceLeaf[] = [];
  let offset = 0;

  const walk = (children: readonly Descendant[], parent: Path) => {
    for (let index = 0; index < children.length; index += 1) {
      const child = children[index];
      const relativePath = [...parent, index];

      if (isTextNode(child)) {
        if (!nodesIsContent(editor, child)) continue;

        const start = offset;

        offset += child.text.length;
        chunks.push(child.text);
        leaves.push({ end: offset, relativePath, start });
        continue;
      }

      if (editor.state.schema.isVoid(child)) {
        chunks.push('\uFFFC');
        offset += 1;
        continue;
      }

      walk(child.children, relativePath);
    }
  };

  walk(block.children, []);

  return { leaves, text: chunks.join('') };
};

const rangeFromSentenceProjection = (
  projection: ProjectedSentenceBlock,
  blockPath: Path,
  start: number,
  end: number
): Range | null => {
  let anchor: Point | null = null;
  let focus: Point | null = null;

  for (const leaf of projection.leaves) {
    if (!anchor && leaf.start <= start && start < leaf.end) {
      anchor = {
        offset: start - leaf.start,
        path: [...blockPath, ...leaf.relativePath],
      };
    }
    if (!focus && leaf.start < end && end <= leaf.end) {
      focus = {
        offset: end - leaf.start,
        path: [...blockPath, ...leaf.relativePath],
      };
    }
    if (anchor && focus) return { anchor, focus };
  }

  return null;
};

const offsetInSentenceProjection = (
  projection: ProjectedSentenceBlock,
  blockPath: Path,
  point: Point
): number | null => {
  if (!pathIsDescendant(point.path, blockPath)) return null;

  const relative = point.path.slice(blockPath.length);

  for (const leaf of projection.leaves) {
    if (pathEquals(leaf.relativePath, relative)) {
      return leaf.start + point.offset;
    }
  }

  return null;
};

const sentenceItemAttributes = (
  mode: SentenceLensMode,
  item: SentenceLensItem
): DecorationAttributes => {
  if (mode === 'roles' && item.primaryRole) {
    const role = ROLE_SPECS[item.primaryRole];

    return {
      className: role.highlightClass,
      'data-sentence-id': item.id,
      'data-sentence-lens': 'roles',
      'data-sentence-role': role.id,
    };
  }

  return {
    className: BUCKET_META[item.bucket].highlightClass,
    'data-sentence-bucket': item.bucket,
    'data-sentence-id': item.id,
    'data-sentence-lens': 'length',
  };
};

const NO_SENTENCE_ITEMS: readonly SentenceLensItem[] = Object.freeze([]);
const EMPTY_LENGTH_REPORT: SentenceLengthReport = computeSentenceLengthReport(
  []
);
const NO_ROLE_SUMMARY: readonly SentenceRoleSummaryItem[] = Object.freeze([]);
const EMPTY_SENTENCE_DECORATIONS: readonly MarkDecoration[] = Object.freeze([]);

const sentenceLensInitialState: SentenceLensPluginState = {
  active: false,
  classifier: null,
  mode: 'off',
  rolePreset: 'editorial',
  version: 0,
};

type SentenceLensRuntime = Readonly<{
  at: (view: Editor) => SentenceLensItem | null;
  lengthReport: () => SentenceLengthReport;
  mode: () => SentenceLensMode;
  range: (id: string) => Range | null;
  rolePreset: () => SentenceRolePresetId;
  roleSummary: () => readonly SentenceRoleSummaryItem[];
  select: (view: Editor, id: string) => boolean;
  sentences: () => readonly SentenceLensItem[];
  setClassifier: (classifier: SentenceRoleClassifier | null) => void;
  setMode: (mode: SentenceLensMode) => void;
  setRolePreset: (rolePreset: SentenceRolePresetId) => void;
  stepBucket: (view: Editor, bucket: SentenceLengthBucket) => boolean;
  stepRole: (view: Editor, roleId: SentenceRoleId) => boolean;
}>;

const sentenceLensRuntimes = new WeakMap<object, SentenceLensRuntime>();

const getSentenceLensRuntime = (editor: Editor): SentenceLensRuntime | null =>
  hasPlugin(editor, BaseSentenceLensPlugin)
    ? (sentenceLensRuntimes.get(
        getPluginStore(editor, BaseSentenceLensPlugin)
      ) ?? null)
    : null;

/** Sentence under the caret in the active lens mode, or null. */
export function sentenceLensAt(editor: Editor): SentenceLensItem | null {
  return getSentenceLensRuntime(editor)?.at(editor) ?? null;
}

/** Live 5-bucket sentence-length distribution, histogram, and rebalance suggestions. */
export function sentenceLensLengthReport(editor: Editor): SentenceLengthReport {
  return getSentenceLensRuntime(editor)?.lengthReport() ?? EMPTY_LENGTH_REPORT;
}

/** Active sentence highlight lens mode (`off` | `length` | `roles`). */
export function sentenceLensMode(editor: Editor): SentenceLensMode {
  return getSentenceLensRuntime(editor)?.mode() ?? 'off';
}

/** Document range for a sentence lens item ID, or null. */
export function sentenceLensRange(editor: Editor, id: string): Range | null {
  return getSentenceLensRuntime(editor)?.range(id) ?? null;
}

/** Active semantic sentence role preset (`editorial` | `enterprise`). */
export function sentenceLensRolePreset(editor: Editor): SentenceRolePresetId {
  return getSentenceLensRuntime(editor)?.rolePreset() ?? 'editorial';
}

/** Per-role sentence counts and shares for the active semantic role preset. */
export function sentenceLensRoleSummary(
  editor: Editor
): readonly SentenceRoleSummaryItem[] {
  return getSentenceLensRuntime(editor)?.roleSummary() ?? NO_ROLE_SUMMARY;
}

/** Analyzed sentences in document order for the active lens mode. */
export function sentenceLensSentences(
  editor: Editor
): readonly SentenceLensItem[] {
  return getSentenceLensRuntime(editor)?.sentences() ?? NO_SENTENCE_ITEMS;
}

/** Set or clear a custom semantic sentence role classifier. */
export function sentenceLensSetClassifier(
  editor: Editor,
  classifier: SentenceRoleClassifier | null
): void {
  getSentenceLensRuntime(editor)?.setClassifier(classifier);
}

/** Switch the active sentence highlight lens mode. */
export function sentenceLensSetMode(
  editor: Editor,
  mode: SentenceLensMode
): void {
  getSentenceLensRuntime(editor)?.setMode(mode);
}

/** Switch the active semantic sentence role preset. */
export function sentenceLensSetRolePreset(
  editor: Editor,
  rolePreset: SentenceRolePresetId
): void {
  getSentenceLensRuntime(editor)?.setRolePreset(rolePreset);
}

/** Select the sentence range for a sentence lens item ID. */
export function sentenceLensSelect(editor: Editor, id: string): boolean {
  return getSentenceLensRuntime(editor)?.select(editor, id) ?? false;
}

/** Step selection to the next sentence matching `bucket`. */
export function sentenceLensStepBucket(
  editor: Editor,
  bucket: SentenceLengthBucket
): boolean {
  return getSentenceLensRuntime(editor)?.stepBucket(editor, bucket) ?? false;
}

/** Step selection to the next sentence matching `roleId`. */
export function sentenceLensStepRole(
  editor: Editor,
  roleId: SentenceRoleId
): boolean {
  return getSentenceLensRuntime(editor)?.stepRole(editor, roleId) ?? false;
}

/**
 * View-local dual-mode sentence highlight lens (`Off | Sentence length | Sentence roles`).
 * Paints transient decorations with `static: false` (zero canonical document mutation)
 * and keeps its own per-block cache independent of `platejs/diagnostics` action bridges.
 */
type SentenceLensRefresh = (hint?: {
  readonly clear?: boolean;
  readonly nodeKeys?: 'all' | readonly unknown[];
}) => void;

interface SentenceLensInstance {
  readonly dispose: () => void;
  readonly observe: (refresh: SentenceLensRefresh) => () => void;
  readonly onCommit: (commit: Commit) => void;
  readonly read: (
    view: Editor,
    entry: readonly [Descendant, Path]
  ) => readonly MarkDecoration[];
  readonly runtime: SentenceLensRuntime;
}

const sentenceLensInstances = new WeakMap<object, SentenceLensInstance>();

function ensureSentenceLensInstance(editor: Editor): SentenceLensInstance {
  const pluginStore = getPluginStore<SentenceLensPluginState>(
    editor,
    BaseSentenceLensPlugin
  );
  const existing = sentenceLensInstances.get(pluginStore);
  if (existing) return existing;

  const blockCache = new WeakMap<ElementNode, CachedBlockSentences>();
  const blockIds = new WeakMap<ElementNode, number>();
  const inflightByBlock = new Map<ElementNode, AbortController>();
  const listeners = new Set<() => void>();
  let nextBlockId = 1;
  let revision = 0;

  let indexCache: Readonly<{
    byId: ReadonlyMap<
      string,
      Readonly<{
        blockPath: Path;
        entry: CachedSentenceEntry;
        projection: ProjectedSentenceBlock;
      }>
    >;
    children: readonly Descendant[] | null;
    classifier: SentenceRoleClassifier | null;
    items: readonly SentenceLensItem[];
    mode: SentenceLensMode;
    report: SentenceLengthReport;
    revision: number;
    rolePreset: SentenceRolePresetId;
    roleSummary: readonly SentenceRoleSummaryItem[];
  }> = {
    byId: new Map(),
    children: null,
    classifier: null,
    items: NO_SENTENCE_ITEMS,
    mode: 'off',
    report: EMPTY_LENGTH_REPORT,
    revision: -1,
    rolePreset: 'editorial',
    roleSummary: NO_ROLE_SUMMARY,
  };

  let atCache: Readonly<{
    item: SentenceLensItem | null;
    revision: number;
    selection: Range | null;
  }> = {
    item: null,
    revision: -1,
    selection: null,
  };

  const getBlockId = (block: ElementNode): number => {
    let id = blockIds.get(block);

    if (id === undefined) {
      id = nextBlockId;
      nextBlockId += 1;
      blockIds.set(block, id);
    }

    return id;
  };

  const abortAllInflight = () => {
    for (const controller of inflightByBlock.values()) {
      controller.abort();
    }
    inflightByBlock.clear();
  };

  const bumpRevision = () => {
    revision += 1;
    pluginStore.set({
      active: pluginStore.get('mode') !== 'off',
      version: revision,
    });
    for (const listener of listeners) {
      listener();
    }
  };

  const buildEntries = (
    block: ElementNode,
    sentences: readonly SentenceSegment[],
    mode: SentenceLensMode,
    rolePreset: SentenceRolePresetId,
    roleScores?: ReadonlyArray<readonly SentenceRoleScore[]>
  ): readonly CachedSentenceEntry[] => {
    const blockId = getBlockId(block);

    return Object.freeze(
      sentences.map((sentence, index) => {
        const bucket = getSentenceLengthBucket(sentence.words);
        const sentenceKey = `${blockId}:${index}:${sentence.start}:${sentence.end}`;
        const id = `sl:${blockId}:${index}`;
        const scores = roleScores?.[index];
        const primaryRole = scores?.[0]?.id;

        return Object.freeze({
          end: sentence.end,
          item: Object.freeze({
            bucket,
            id,
            ...(primaryRole !== undefined ? { primaryRole } : {}),
            ...(mode === 'roles' ? { rolePreset } : {}),
            ...(scores !== undefined ? { scores } : {}),
            sentenceKey,
            text: sentence.text,
            words: sentence.words,
          }),
          start: sentence.start,
        });
      })
    );
  };

  const analyzeBlock = (
    block: ElementNode,
    mode: SentenceLensMode,
    rolePreset: SentenceRolePresetId,
    classifier: SentenceRoleClassifier | null
  ): CachedBlockSentences => {
    const cached = blockCache.get(block);

    if (
      cached &&
      cached.mode === mode &&
      cached.rolePreset === rolePreset &&
      cached.classifier === classifier
    ) {
      return cached;
    }

    const projection = projectSentenceBlock(editor, block);
    const sentences = segmentSentences(projection.text);

    if (sentences.length === 0) {
      const empty: CachedBlockSentences = {
        classifier,
        entries: [],
        mode,
        projection,
        rolePreset,
      };

      blockCache.set(block, empty);

      return empty;
    }

    if (mode === 'length') {
      const entry: CachedBlockSentences = {
        classifier,
        entries: buildEntries(block, sentences, mode, rolePreset),
        mode,
        projection,
        rolePreset,
      };

      blockCache.set(block, entry);

      return entry;
    }

    const fallbackScores = sentences.map((sentence) =>
      classifySentenceRoles(sentence.text, rolePreset)
    );

    if (classifier) {
      const inflight = inflightByBlock.get(block);

      inflight?.abort();

      const abortController = new AbortController();
      const { roles } = SENTENCE_ROLE_PRESETS[rolePreset];
      const result = classifier(sentences, {
        block,
        editor,
        preset: rolePreset,
        signal: abortController.signal,
      });

      if (
        result !== null &&
        typeof result === 'object' &&
        'then' in result &&
        typeof result.then === 'function'
      ) {
        inflightByBlock.set(block, abortController);
        const pendingEntry: CachedBlockSentences = {
          classifier,
          entries: buildEntries(
            block,
            sentences,
            mode,
            rolePreset,
            fallbackScores
          ),
          mode,
          projection,
          rolePreset,
        };

        blockCache.set(block, pendingEntry);

        void Promise.resolve(result)
          .then((scored) => {
            if (abortController.signal.aborted) return;
            inflightByBlock.delete(block);
            if (
              pluginStore.get('mode') !== mode ||
              pluginStore.get('rolePreset') !== rolePreset ||
              pluginStore.get('classifier') !== classifier
            ) {
              return;
            }
            const resolvedScores = sentences.map((sentence, idx) =>
              scored[idx]?.length
                ? normalizeScores(roles, scored[idx])
                : classifySentenceRoles(sentence.text, rolePreset)
            );

            blockCache.set(block, {
              classifier,
              entries: buildEntries(
                block,
                sentences,
                mode,
                rolePreset,
                resolvedScores
              ),
              mode,
              projection,
              rolePreset,
            });
            bumpRevision();
          })
          .catch(() => {
            inflightByBlock.delete(block);
          });

        return pendingEntry;
      }

      const syncScored = result as ReadonlyArray<
        readonly SentenceRoleInputScore[]
      >;
      const resolvedScores = sentences.map((sentence, idx) =>
        syncScored[idx]?.length
          ? normalizeScores(roles, syncScored[idx])
          : classifySentenceRoles(sentence.text, rolePreset)
      );
      const entry: CachedBlockSentences = {
        classifier,
        entries: buildEntries(
          block,
          sentences,
          mode,
          rolePreset,
          resolvedScores
        ),
        mode,
        projection,
        rolePreset,
      };

      blockCache.set(block, entry);

      return entry;
    }

    const entry: CachedBlockSentences = {
      classifier,
      entries: buildEntries(block, sentences, mode, rolePreset, fallbackScores),
      mode,
      projection,
      rolePreset,
    };

    blockCache.set(block, entry);

    return entry;
  };

  const ensureIndex = () => {
    const mode = pluginStore.get('mode');
    const rolePreset = pluginStore.get('rolePreset');
    const classifier = pluginStore.get('classifier');
    const children = childrenGet(editor);

    if (mode === 'off') {
      if (indexCache.mode !== 'off') {
        indexCache = {
          byId: new Map(),
          children,
          classifier,
          items: NO_SENTENCE_ITEMS,
          mode: 'off',
          report: EMPTY_LENGTH_REPORT,
          revision,
          rolePreset,
          roleSummary: NO_ROLE_SUMMARY,
        };
      }

      return indexCache;
    }

    if (
      indexCache.children === children &&
      indexCache.mode === mode &&
      indexCache.rolePreset === rolePreset &&
      indexCache.classifier === classifier &&
      indexCache.revision === revision
    ) {
      return indexCache;
    }

    const byId = new Map<
      string,
      Readonly<{
        blockPath: Path;
        entry: CachedSentenceEntry;
        projection: ProjectedSentenceBlock;
      }>
    >();
    const items: SentenceLensItem[] = [];

    const walkBlocks = (nodes: readonly Descendant[], parentPath: Path) => {
      for (let index = 0; index < nodes.length; index += 1) {
        const node = nodes[index];

        if (!isElementNode(node)) continue;

        const path = [...parentPath, index];

        const element: ElementNode = node;

        if (isProseTextElement(editor, element)) {
          const analyzed = analyzeBlock(element, mode, rolePreset, classifier);

          for (const entry of analyzed.entries) {
            items.push(entry.item);
            byId.set(entry.item.id, {
              blockPath: path,
              entry,
              projection: analyzed.projection,
            });
          }
          continue;
        }

        if (
          !editor.state.schema.isVoid(element) &&
          element.children.length > 0
        ) {
          walkBlocks(element.children, path);
        }
      }
    };

    walkBlocks(children, []);

    const frozenItems = Object.freeze(items);
    const report = computeSentenceLengthReport(frozenItems);
    const presetRoles = SENTENCE_ROLE_PRESETS[rolePreset].roles;
    const roleCounts = presetRoles.map(
      (roleId) => items.filter((item) => item.primaryRole === roleId).length
    );
    const rolePercentages = allocateIntegerShares(roleCounts, 100, false);
    const roleSummary = Object.freeze(
      presetRoles.map((roleId, idx) => ({
        count: roleCounts[idx],
        id: roleId,
        label: ROLE_SPECS[roleId].label,
        percentage: rolePercentages[idx],
      }))
    );

    indexCache = {
      byId,
      children,
      classifier,
      items: frozenItems,
      mode,
      report,
      revision,
      rolePreset,
      roleSummary,
    };

    return indexCache;
  };

  const resolveRange = (id: string): Range | null => {
    const found = ensureIndex().byId.get(id);

    if (!found) return null;

    return rangeFromSentenceProjection(
      found.projection,
      found.blockPath,
      found.entry.start,
      found.entry.end
    );
  };

  const resolveMatchingRanges = (
    predicate: (item: SentenceLensItem) => boolean
  ) => {
    const matches: Array<Readonly<{ id: string; range: Range }>> = [];

    for (const item of ensureIndex().items) {
      if (!predicate(item)) continue;

      const range = resolveRange(item.id);

      if (range) matches.push({ id: item.id, range });
    }

    return matches;
  };

  const pickNextRange = (
    selection: Range | null,
    matches: ReadonlyArray<Readonly<{ id: string; range: Range }>>
  ) => {
    if (matches.length === 0) return null;
    if (!selection) return matches[0];

    const exactIndex = matches.findIndex((entry) =>
      rangeEquals(selection, entry.range)
    );

    if (exactIndex !== -1) {
      return matches[(exactIndex + 1) % matches.length];
    }

    const selectionEnd = rangeEnd(selection);
    const nextAfter = matches.find((entry) =>
      pointIsAfter(rangeStart(entry.range), selectionEnd)
    );

    return nextAfter ?? matches[0];
  };

  const runtime: SentenceLensRuntime = {
    at: (view: Editor): SentenceLensItem | null => {
      const mode = pluginStore.get('mode');

      if (mode === 'off') return null;

      const selection = selectionGet(view);

      if (!selection) return null;

      const current = ensureIndex();

      if (
        atCache.revision === current.revision &&
        atCache.selection !== null &&
        rangeEquals(atCache.selection, selection)
      ) {
        return atCache.item;
      }

      const { focus } = selection;
      let matched: SentenceLensItem | null = null;

      for (const info of current.byId.values()) {
        const offset = offsetInSentenceProjection(
          info.projection,
          info.blockPath,
          focus
        );

        if (
          offset !== null &&
          offset >= info.entry.start &&
          offset <= info.entry.end
        ) {
          matched = info.entry.item;
          break;
        }
      }

      atCache = {
        item: matched,
        revision: current.revision,
        selection,
      };

      return matched;
    },
    lengthReport: (): SentenceLengthReport => ensureIndex().report,
    mode: (): SentenceLensMode => pluginStore.get('mode'),
    range: (id: string): Range | null => resolveRange(id),
    rolePreset: (): SentenceRolePresetId => pluginStore.get('rolePreset'),
    roleSummary: (): readonly SentenceRoleSummaryItem[] =>
      pluginStore.get('mode') === 'roles'
        ? ensureIndex().roleSummary
        : NO_ROLE_SUMMARY,
    select: (view: Editor, id: string): boolean => {
      if (pluginStore.get('mode') === 'off') return false;

      const range = resolveRange(id);

      if (!range) return false;
      if (!view.state.readOnly) {
        view.update((tx) => {
          selectionSet(tx, range);
        });
      }

      return true;
    },
    sentences: (): readonly SentenceLensItem[] => ensureIndex().items,
    setClassifier: (classifier: SentenceRoleClassifier | null) => {
      abortAllInflight();
      pluginStore.set({ classifier });
      if (pluginStore.get('mode') === 'roles') {
        bumpRevision();
        ensureIndex();
      }
    },
    setMode: (mode: SentenceLensMode) => {
      if (pluginStore.get('mode') === mode) return;
      abortAllInflight();
      pluginStore.set({ active: mode !== 'off', mode });
      bumpRevision();
      if (mode !== 'off') {
        ensureIndex();
      }
    },
    setRolePreset: (rolePreset: SentenceRolePresetId) => {
      if (pluginStore.get('rolePreset') === rolePreset) return;
      abortAllInflight();
      pluginStore.set({ rolePreset });
      if (pluginStore.get('mode') === 'roles') {
        bumpRevision();
        ensureIndex();
      }
    },
    stepBucket: (view: Editor, bucket: SentenceLengthBucket): boolean => {
      if (pluginStore.get('mode') === 'off') return false;

      const target = pickNextRange(
        selectionGet(view),
        resolveMatchingRanges((item) => item.bucket === bucket)
      );

      if (!target) return false;
      if (!view.state.readOnly) {
        view.update((tx) => {
          selectionSet(tx, target.range);
        });
      }

      return true;
    },
    stepRole: (view: Editor, roleId: SentenceRoleId): boolean => {
      if (pluginStore.get('mode') !== 'roles') return false;

      const target = pickNextRange(
        selectionGet(view),
        resolveMatchingRanges((item) => item.primaryRole === roleId)
      );

      if (!target) return false;
      if (!view.state.readOnly) {
        view.update((tx) => {
          selectionSet(tx, target.range);
        });
      }

      return true;
    },
  };

  sentenceLensRuntimes.set(pluginStore, runtime);

  const instance: SentenceLensInstance = {
    dispose: () => {
      abortAllInflight();
      listeners.clear();
      sentenceLensRuntimes.delete(pluginStore);
      sentenceLensInstances.delete(pluginStore);
    },
    observe: (refresh) => {
      const trigger = () => {
        if (pluginStore.get('mode') === 'off') {
          refresh({ clear: true, nodeKeys: [] });
        } else {
          refresh({ nodeKeys: 'all' });
        }
      };

      listeners.add(trigger);
      const offStore = pluginStore.subscribe(trigger);

      return () => {
        listeners.delete(trigger);
        offStore();
      };
    },
    onCommit: (commit) => {
      if (pluginStore.get('mode') === 'off') return;
      if (!commit.changed.has('document')) return;
      revision += 1;
      pluginStore.set({ version: revision });
    },
    read: (view, [node, path]) => {
      const mode = pluginStore.get('mode');

      if (mode === 'off') return EMPTY_SENTENCE_DECORATIONS;
      if (!isElementNode(node) || !isProseTextElement(view, node)) {
        return EMPTY_SENTENCE_DECORATIONS;
      }

      const analyzed = analyzeBlock(
        node,
        mode,
        pluginStore.get('rolePreset'),
        pluginStore.get('classifier')
      );

      if (analyzed.entries.length === 0) return EMPTY_SENTENCE_DECORATIONS;

      const decorations: MarkDecoration[] = [];

      for (const entry of analyzed.entries) {
        const attributes = sentenceItemAttributes(mode, entry.item);

        for (
          let leafIndex = 0;
          leafIndex < analyzed.projection.leaves.length;
          leafIndex += 1
        ) {
          const leaf = analyzed.projection.leaves[leafIndex];
          const from = Math.max(entry.start, leaf.start);
          const to = Math.min(entry.end, leaf.end);

          if (from >= to) continue;

          const leafPath = [...path, ...leaf.relativePath];

          decorations.push({
            attributes,
            key: `${SENTENCE_LENS_OWNER}:${entry.item.id}:${leafIndex}`,
            kind: 'mark',
            range: {
              anchor: { offset: from - leaf.start, path: leafPath },
              focus: { offset: to - leaf.start, path: leafPath },
            },
          });
        }
      }

      return decorations;
    },
    runtime,
  };

  sentenceLensInstances.set(pluginStore, instance);
  return instance;
}

export const BaseSentenceLensPlugin = definePlugin({
  key: 'sentenceLens',
  build() {
    return [
      provide(pluginStoreFacet, {
        key: 'sentenceLens',
        initialState: sentenceLensInitialState,
      }),
      provide(lifecycleFacet, {
        key: 'sentenceLens',
        mount: ({ editor }) => {
          const instance = ensureSentenceLensInstance(editor);
          return () => instance.dispose();
        },
        onCommit: ({ commit, editor }) => {
          ensureSentenceLensInstance(editor).onCommit(commit);
        },
      }),
      provide(decorationFacet, {
        decorate: {
          observe: ({
            editor,
            refresh,
          }: {
            editor: Editor;
            refresh: SentenceLensRefresh;
          }) => ensureSentenceLensInstance(editor).observe(refresh),
          read: ({
            editor: view,
            entry,
          }: {
            editor: Editor;
            entry: readonly [Descendant, Path];
          }) => ensureSentenceLensInstance(view).read(view, entry),
          static: false,
        },
        pluginKey: 'sentenceLens',
      }),
    ];
  },
});

/** Current view-local sentence highlight lens mode (`off` | `length` | `roles`). */
export function useSentenceLensMode(): SentenceLensMode {
  return usePluginStore(BaseSentenceLensPlugin, 'mode');
}

/** Active semantic sentence role preset (`editorial` | `enterprise`). */
export function useSentenceLensRolePreset(): SentenceRolePresetId {
  return usePluginStore(BaseSentenceLensPlugin, 'rolePreset');
}

/** Analyzed sentences in document order for the active lens mode. */
export function useSentenceLensItems(): readonly SentenceLensItem[] {
  const editor = useEditor();
  const getSnapshot = React.useCallback(
    () => sentenceLensSentences(editor),
    [editor]
  );

  return React.useSyncExternalStore(
    getPluginStore(editor, BaseSentenceLensPlugin).subscribe,
    getSnapshot,
    getSnapshot
  );
}

/** Sentence under the caret in the active lens mode, or null. */
export function useSentenceLensAt(): SentenceLensItem | null {
  const editor = useEditor();
  const lensStore = getPluginStore(editor, BaseSentenceLensPlugin);
  const subscribe = React.useCallback(
    (onChange: () => void) => {
      const offStore = lensStore.subscribe(onChange);
      const offCommit = editor.subscribeCommit(onChange);

      return () => {
        offStore();
        offCommit();
      };
    },
    [editor, lensStore]
  );
  const getSnapshot = React.useCallback(() => sentenceLensAt(editor), [editor]);

  return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Live 5-bucket sentence-length distribution, 20-segment histogram, and rebalance suggestions. */
export function useSentenceLengthReport(): SentenceLengthReport {
  const editor = useEditor();
  const getSnapshot = React.useCallback(
    () => sentenceLensLengthReport(editor),
    [editor]
  );

  return React.useSyncExternalStore(
    getPluginStore(editor, BaseSentenceLensPlugin).subscribe,
    getSnapshot,
    getSnapshot
  );
}

/** Live per-role sentence counts and shares for the active semantic role preset. */
export function useSentenceRoleSummary(): readonly SentenceRoleSummaryItem[] {
  const editor = useEditor();
  const getSnapshot = React.useCallback(
    () => sentenceLensRoleSummary(editor),
    [editor]
  );

  return React.useSyncExternalStore(
    getPluginStore(editor, BaseSentenceLensPlugin).subscribe,
    getSnapshot,
    getSnapshot
  );
}

const formatTopRoleSummary = (scores: readonly SentenceRoleScore[]): string =>
  scores
    .filter((score) => Math.round(score.probability * 100) >= 5)
    .slice(0, 3)
    .map((score) => `${Math.round(score.probability * 100)}% ${score.label}`)
    .join(' · ');

const isCaretInsideDiagnosticSpan = (
  editor: Editor,
  editable: HTMLElement | null
): boolean => {
  if (hasPlugin(editor, LintPlugin) && lintAt(editor).length > 0) {
    return true;
  }
  if (!editable) return false;

  const selection = selectionGet(editor);

  if (!selection) return false;

  const domRange = resolveDOMRange(editor, selection);

  if (!domRange) return false;

  const container =
    domRange.startContainer.nodeType === Node.ELEMENT_NODE
      ? (domRange.startContainer as HTMLElement)
      : domRange.startContainer.parentElement;

  return Boolean(
    container?.closest('[data-lint-severity], [data-diagnostic-severity]')
  );
};

export function SentenceLensTooltip({ editableRef }: EditableSiblingProps) {
  const editor = useEditor();
  const mode = useSentenceLensMode();
  const caretSentence = useSentenceLensAt();
  const allSentences = useSentenceLensItems();
  const version = usePluginStore(BaseSentenceLensPlugin, 'version');
  const focused = useEditorFocused();
  const readOnly = useEditorReadOnly();
  const editableElement = useEditorEditableElement(editor);
  const [closed, setClosed] = React.useState<Readonly<{
    mode: SentenceLensMode;
    sentenceKey: string;
  }> | null>(null);
  const [hovered, setHovered] = React.useState<Readonly<{
    id: string;
    mode: SentenceLensMode;
  }> | null>(null);
  const [layoutTick, setLayoutTick] = React.useState(0);
  const hoverTimerRef = React.useRef<number | null>(null);
  const hoverTimerKindRef = React.useRef<'close' | 'open' | null>(null);
  const hoveredSpanRef = React.useRef<HTMLElement | null>(null);

  const dismissHover = React.useCallback(() => {
    clearTimer(hoverTimerRef, hoverTimerKindRef);
    hoveredSpanRef.current = null;
    setHovered(null);
  }, []);

  const scheduleHoverClose = React.useCallback(() => {
    restartTimer(
      hoverTimerRef,
      hoverTimerKindRef,
      'close',
      HOVER_CLOSE_DELAY_MS,
      () => {
        hoveredSpanRef.current = null;
        setHovered(null);
      }
    );
  }, []);

  const cancelHoverClose = React.useCallback(() => {
    if (hoverTimerKindRef.current === 'close') {
      clearTimer(hoverTimerRef, hoverTimerKindRef);
    }
  }, []);

  const { diagnosticAtCaret, manualRange, matchesSentence } = useEditorSelector(
    (current) => {
      if (mode === 'off') {
        return {
          diagnosticAtCaret: false,
          manualRange: false,
          matchesSentence: false,
        };
      }

      const selection = selectionGet(current);
      const activeSentence = sentenceLensAt(current);
      const expanded =
        selection !== null &&
        isRange(selection) &&
        !rangeIsCollapsed(selection);
      const sentenceRange = activeSentence
        ? sentenceLensRange(current, activeSentence.id)
        : null;
      const matched = Boolean(
        expanded && sentenceRange && rangeEquals(selection, sentenceRange)
      );

      return {
        diagnosticAtCaret: isCaretInsideDiagnosticSpan(
          current,
          editableElement ?? editableRef.current
        ),
        manualRange: expanded && !matched,
        matchesSentence: matched,
      };
    },
    {
      equalityFn: (a, b) =>
        a.diagnosticAtCaret === b.diagnosticAtCaret &&
        a.manualRange === b.manualRange &&
        a.matchesSentence === b.matchesSentence,
    }
  );

  React.useEffect(() => {
    if (!closed) return undefined;

    const editable = editableElement ?? editableRef.current;
    const onCommit = () => {
      const nextKey = sentenceLensAt(editor)?.sentenceKey ?? null;

      if (nextKey !== closed.sentenceKey) {
        setClosed(null);
      }
    };
    const onFocusOut = () => {
      setClosed(null);
    };
    const offCommit = editor.subscribeCommit(onCommit);

    editable?.addEventListener('focusout', onFocusOut);

    return () => {
      offCommit();
      editable?.removeEventListener('focusout', onFocusOut);
    };
  }, [closed, editableElement, editableRef, editor]);

  const isClosedAtCaret =
    closed !== null &&
    closed.mode === mode &&
    closed.sentenceKey === caretSentence?.sentenceKey;
  const caretOpen =
    mode === 'roles' &&
    caretSentence !== null &&
    focused &&
    !readOnly &&
    !manualRange &&
    !diagnosticAtCaret &&
    !isClosedAtCaret;

  const hoveredId =
    hovered !== null && hovered.mode === mode ? hovered.id : null;
  const hoveredSentence = React.useMemo(() => {
    if (mode === 'off' || caretOpen || manualRange || hoveredId === null) {
      return null;
    }

    return allSentences.find((item) => item.id === hoveredId) ?? null;
  }, [allSentences, caretOpen, hoveredId, manualRange, mode]);

  const isHoverMode = !caretOpen && hoveredSentence !== null;
  const activeSentence = caretOpen ? caretSentence : hoveredSentence;
  const activeId = activeSentence?.id;

  useYieldFloatingToolbar(matchesSentence, {
    dismissOnClose: matchesSentence,
    mode: 'desktop',
  });

  React.useEffect(() => {
    if (mode === 'off') return undefined;

    const editable = editableElement ?? editableRef.current;

    if (!editable) return undefined;

    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return;

      const target = event.target instanceof HTMLElement ? event.target : null;

      // Yield hover inspection whenever the pointer rests on a lint or guardrail underline.
      if (target?.closest('[data-lint-severity], [data-diagnostic-severity]')) {
        if (hoveredSpanRef.current !== null) {
          hoveredSpanRef.current = null;
          scheduleHoverClose();
        }
        return;
      }

      const span = target?.closest<HTMLElement>('[data-sentence-id]') ?? null;

      if (!span || !editable.contains(span)) {
        if (hoveredSpanRef.current !== null) {
          hoveredSpanRef.current = null;
          scheduleHoverClose();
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
          const id = span.dataset.sentenceId ?? null;

          setHovered(id ? { id, mode } : null);
        }
      );
    };

    const onPointerLeave = () => {
      hoveredSpanRef.current = null;
      scheduleHoverClose();
    };

    const onPointerDown = () => {
      dismissHover();
    };

    editable.addEventListener('pointermove', onPointerMove);
    editable.addEventListener('pointerleave', onPointerLeave);
    editable.addEventListener('pointerdown', onPointerDown);

    return () => {
      editable.removeEventListener('pointermove', onPointerMove);
      editable.removeEventListener('pointerleave', onPointerLeave);
      editable.removeEventListener('pointerdown', onPointerDown);
      dismissHover();
    };
  }, [dismissHover, editableElement, editableRef, mode, scheduleHoverClose]);

  const isOpen = mode !== 'off' && activeSentence !== null;

  React.useEffect(() => {
    if (!isOpen) return undefined;

    return editor.subscribeCommit((commit) => {
      if (commit.changed.has('document')) {
        setLayoutTick((tick) => tick + 1);
      }
    });
  }, [editor, isOpen]);

  React.useEffect(() => {
    if (!isHoverMode) return undefined;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') dismissHover();
    };

    document.addEventListener('keydown', onKeyDown);

    return () => document.removeEventListener('keydown', onKeyDown);
  }, [dismissHover, isHoverMode]);

  const measure = React.useMemo(
    () =>
      !isOpen || activeId === undefined
        ? null
        : () => {
            void layoutTick;
            void version;
            const range = sentenceLensRange(editor, activeId);
            const domRange = range && resolveDOMRange(editor, range);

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

            return [];
          },
    [activeId, editor, isOpen, layoutTick, version]
  );
  const { anchor, hidden } = useVisibleAnchor({ editableRef, measure });

  if (!isOpen || !activeSentence) return null;

  const topScores =
    activeSentence.scores
      ?.filter((score) => Math.round(score.probability * 100) >= 5)
      .slice(0, 3) ?? [];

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
        className="flex w-72 flex-col gap-2 p-2.5"
        data-lens-mode={mode}
        data-mode={isHoverMode ? 'hover' : 'caret'}
        data-slot="sentence-lens-tooltip"
        onEscapeKeyDown={() => {
          dismissHover();
          if (!isHoverMode) {
            setClosed({ mode, sentenceKey: activeSentence.sentenceKey });
          }
        }}
        onFinalFocus={(event) => event.preventDefault()}
        onInitialFocus={(event) => event.preventDefault()}
        onMouseDown={(event) => event.preventDefault()}
        onPointerEnter={isHoverMode ? cancelHoverClose : undefined}
        onPointerLeave={isHoverMode ? scheduleHoverClose : undefined}
        side="bottom"
      >
        {mode === 'roles' && topScores.length > 0 ? (
          <>
            <p
              className="text-xs font-medium text-foreground"
              data-slot="sentence-role-summary"
            >
              {formatTopRoleSummary(topScores)}
            </p>
            <ul
              aria-label="Sentence role probabilities"
              className="flex flex-col gap-1.5"
            >
              {topScores.map((score) => {
                const percent = Math.round(score.probability * 100);
                const spec = ROLE_SPECS[score.id];

                return (
                  <li
                    className="flex flex-col gap-0.5"
                    data-role-id={score.id}
                    key={score.id}
                  >
                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                      <span className="flex items-center gap-1.5 font-medium text-foreground">
                        <span
                          aria-hidden="true"
                          className={cn(
                            'size-1.5 shrink-0 rounded-full',
                            spec.dotClass
                          )}
                        />
                        {score.label}
                      </span>
                      <span className="tabular-nums">{percent}%</span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                      <div
                        className={cn(
                          'h-full rounded-full transition-[width] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none',
                          spec.barClass
                        )}
                        style={{ width: `${percent}%` }}
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
          </>
        ) : (
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="flex items-center gap-1.5 font-medium text-foreground">
              <span
                aria-hidden="true"
                className={cn(
                  'size-2 shrink-0 rounded-full',
                  BUCKET_META[activeSentence.bucket].dotClass
                )}
              />
              {BUCKET_META[activeSentence.bucket].label}
            </span>
            <span className="text-muted-foreground tabular-nums">
              {activeSentence.words}{' '}
              {activeSentence.words === 1 ? 'word' : 'words'}
            </span>
          </div>
        )}
      </FloatingPopoverContent>
    </FloatingPopover>
  );
}

const LENS_MODE_OPTIONS: ReadonlyArray<
  Readonly<{ label: string; value: SentenceLensMode }>
> = [
  { label: 'Off', value: 'off' },
  { label: 'Sentence length', value: 'length' },
  { label: 'Sentence roles', value: 'roles' },
];

/**
 * Compact `Assist -> Highlights` popover toggling between Off, deterministic
 * Sentence length rhythm (20-segment histogram + bucket stepping + rebalance
 * suggestions), and multi-label Semantic sentence roles.
 */
export function SentenceLensAssist({
  align = 'end',
  className,
}: Readonly<{
  align?: 'center' | 'end' | 'start';
  className?: string;
}> = {}) {
  const editor = useEditor();
  const editableElement = useEditorEditableElement(editor);
  const mode = useSentenceLensMode();
  const rolePreset = useSentenceLensRolePreset();
  const lengthReport = useSentenceLengthReport();
  const roleSummary = useSentenceRoleSummary();
  const [open, setOpen] = React.useState(false);

  const scrollSelectionIntoView = () => {
    const selection = selectionGet(editor);

    if (selection) {
      scrollEditorIntoView(editor, selection, { scrollMode: 'if-needed' });
    }
    focusEditor(editor);
  };

  return (
    <FloatingPopover
      isInside={(target) => Boolean(editableElement?.contains(target))}
      onOpenChange={setOpen}
      open={open}
    >
      <FloatingPopoverTrigger>
        <Button
          aria-label="Assist highlights"
          className={cn(
            'h-7 gap-1.5 px-2 text-xs font-normal',
            mode !== 'off' && 'bg-accent text-accent-foreground',
            className
          )}
          data-lens-mode={mode}
          data-slot="sentence-lens-trigger"
          size="sm"
          type="button"
          variant={mode === 'off' ? 'ghost' : 'secondary'}
        >
          <HighlighterIcon className="size-3.5" />
          <span>Assist</span>
          {mode !== 'off' && (
            <span className="hidden rounded bg-background/80 px-1 py-0.5 text-xs font-medium text-foreground sm:inline">
              {mode === 'length' ? 'Length' : 'Roles'}
            </span>
          )}
        </Button>
      </FloatingPopoverTrigger>
      <FloatingPopoverContent
        align={align}
        className="flex w-80 flex-col gap-3 p-3"
        data-slot="sentence-lens-popover"
        onFinalFocus={(event) => event.preventDefault()}
        onInitialFocus={(event) => event.preventDefault()}
      >
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            Highlights
          </span>
          <div
            aria-label="Highlight mode"
            className="grid grid-cols-[auto_1fr_1fr] gap-1 rounded-md bg-muted/70 p-0.5"
            role="radiogroup"
          >
            {LENS_MODE_OPTIONS.map((option) => {
              const selected = mode === option.value;

              return (
                <button
                  aria-checked={selected}
                  className={cn(
                    'rounded-sm px-2 py-1 text-xs font-medium whitespace-nowrap transition-colors duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none',
                    selected
                      ? 'bg-background text-foreground shadow-2xs'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                  data-lens-option={option.value}
                  key={option.value}
                  onClick={() => sentenceLensSetMode(editor, option.value)}
                  onMouseDown={(event) => event.preventDefault()}
                  role="radio"
                  type="button"
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>

        {mode === 'length' && (
          <div
            className="flex flex-col gap-3 border-t pt-2.5"
            data-slot="sentence-length-panel"
          >
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-xs font-medium text-foreground">
                Sentence rhythm
              </span>
              <span className="text-xs text-muted-foreground tabular-nums">
                {lengthReport.total}{' '}
                {lengthReport.total === 1 ? 'sentence' : 'sentences'}
              </span>
            </div>

            <div
              aria-label="Sentence length distribution"
              className="flex items-center gap-0.5"
              data-slot="sentence-length-histogram"
              role="img"
            >
              {lengthReport.histogram.map((bucket, index) => (
                <span
                  className={cn(
                    'h-3.5 flex-1 rounded-[2px]',
                    bucket ? BUCKET_META[bucket].pillClass : 'bg-muted'
                  )}
                  data-bucket={bucket ?? 'empty'}
                  key={index}
                />
              ))}
            </div>

            <ul
              aria-label="Sentence length buckets"
              className="flex flex-col gap-1"
            >
              {lengthReport.buckets.map((stat) => (
                <li key={stat.bucket}>
                  <button
                    className="flex w-full items-center justify-between gap-2 rounded-sm px-1.5 py-1 text-left text-xs transition-colors duration-150 hover:bg-accent disabled:cursor-default disabled:opacity-50 disabled:hover:bg-transparent"
                    data-bucket-button={stat.bucket}
                    disabled={stat.count === 0}
                    onClick={() => {
                      if (sentenceLensStepBucket(editor, stat.bucket)) {
                        scrollSelectionIntoView();
                      }
                    }}
                    onMouseDown={(event) => event.preventDefault()}
                    type="button"
                  >
                    <span className="flex items-center gap-2">
                      <span
                        aria-hidden="true"
                        className={cn(
                          'size-2 shrink-0 rounded-full',
                          BUCKET_META[stat.bucket].dotClass
                        )}
                      />
                      <span className="font-medium text-foreground">
                        {stat.label}
                      </span>
                    </span>
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {stat.count} · {stat.percentage}%
                    </span>
                  </button>
                </li>
              ))}
            </ul>

            <div
              className="flex flex-col gap-1 border-t pt-2"
              data-slot="sentence-length-suggestions"
            >
              <span className="text-xs font-medium text-muted-foreground">
                Suggestions
              </span>
              {lengthReport.suggestions.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  {lengthReport.total < 2
                    ? 'Write at least two sentences to inspect cadence.'
                    : 'Balanced sentence rhythm across lengths.'}
                </p>
              ) : (
                <ul className="flex flex-col gap-1">
                  {lengthReport.suggestions.map((suggestion) => (
                    <li key={`${suggestion.kind}:${suggestion.bucket}`}>
                      {suggestion.kind === 'remove' ? (
                        <button
                          className="flex w-full items-center gap-1.5 rounded-sm px-1 py-0.5 text-left text-xs text-foreground hover:bg-accent"
                          onClick={() => {
                            if (
                              sentenceLensStepBucket(editor, suggestion.bucket)
                            ) {
                              scrollSelectionIntoView();
                            }
                          }}
                          onMouseDown={(event) => event.preventDefault()}
                          type="button"
                        >
                          <span
                            aria-hidden="true"
                            className={cn(
                              'size-1.5 shrink-0 rounded-full',
                              BUCKET_META[suggestion.bucket].dotClass
                            )}
                          />
                          <span>{suggestion.message}</span>
                        </button>
                      ) : (
                        <div className="flex items-center gap-1.5 px-1 py-0.5 text-xs text-muted-foreground">
                          <span
                            aria-hidden="true"
                            className={cn(
                              'size-1.5 shrink-0 rounded-full',
                              BUCKET_META[suggestion.bucket].dotClass
                            )}
                          />
                          <span>{suggestion.message}</span>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}

        {mode === 'roles' && (
          <div
            className="flex flex-col gap-2.5 border-t pt-2.5"
            data-slot="sentence-roles-panel"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground">
                Role lens
              </span>
              <div
                aria-label="Role preset"
                className="flex items-center gap-0.5 rounded bg-muted/70 p-0.5"
                role="radiogroup"
              >
                {(['editorial', 'enterprise'] as const).map((presetId) => {
                  const selected = rolePreset === presetId;

                  return (
                    <button
                      aria-checked={selected}
                      className={cn(
                        'rounded-xs px-1.5 py-0.5 text-xs font-medium transition-colors duration-150',
                        selected
                          ? 'bg-background text-foreground shadow-2xs'
                          : 'text-muted-foreground hover:text-foreground'
                      )}
                      data-role-preset={presetId}
                      key={presetId}
                      onClick={() =>
                        sentenceLensSetRolePreset(editor, presetId)
                      }
                      onMouseDown={(event) => event.preventDefault()}
                      role="radio"
                      type="button"
                    >
                      {SENTENCE_ROLE_PRESETS[presetId].label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-wrap gap-1">
              {roleSummary.map((item) => (
                <button
                  className="inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs transition-colors duration-150 hover:bg-accent disabled:cursor-default disabled:opacity-45 disabled:hover:bg-transparent"
                  data-role-chip={item.id}
                  disabled={item.count === 0}
                  key={item.id}
                  onClick={() => {
                    if (sentenceLensStepRole(editor, item.id)) {
                      scrollSelectionIntoView();
                    }
                  }}
                  onMouseDown={(event) => event.preventDefault()}
                  type="button"
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      'size-1.5 shrink-0 rounded-full',
                      ROLE_SPECS[item.id].dotClass
                    )}
                  />
                  <span>{item.label}</span>
                  <span className="text-muted-foreground tabular-nums">
                    {item.count}
                  </span>
                </button>
              ))}
            </div>

            <p className="text-xs text-muted-foreground">
              Hover or click a highlighted sentence to inspect role
              probabilities.
            </p>
          </div>
        )}
      </FloatingPopoverContent>
    </FloatingPopover>
  );
}

export const SentenceLensPlugin = withReactExtensions(
  BaseSentenceLensPlugin,
  () => [
    provide(slotFacet, {
      component: SentenceLensTooltip,
      name: 'afterEditable',
      pluginKey: BaseSentenceLensPlugin.key,
    }),
  ]
);

export const LintKit = [
  LintPlugin.configure({
    initialState: { rules: [fillerWords, commaSpacing] },
  }),
  provide(decorationFacet, {
    decorate: {
      attributes: {
        className:
          'underline decoration-wavy decoration-from-font underline-offset-4 data-[lint-severity=error]:decoration-destructive data-[lint-severity=info]:decoration-sky-600 dark:data-[lint-severity=info]:decoration-sky-400 data-[lint-severity=warning]:decoration-amber-600 dark:data-[lint-severity=warning]:decoration-amber-400',
      },
    },
    pluginKey: LintPlugin.key,
  }),
  keymap(LintPlugin.key, {
    fix: {
      keys: 'alt+enter',
      handler: ({ editor }: { editor: Editor }) => applyPrimaryLintFix(editor),
    },
    next: {
      keys: 'f8',
      handler: ({ editor }: { editor: Editor }) => {
        lintMove(editor, 1);
      },
    },
    previous: {
      keys: 'shift+f8',
      handler: ({ editor }: { editor: Editor }) => {
        lintMove(editor, -1);
      },
    },
  }),
  provide(slotFacet, {
    component: LintPopover,
    name: 'afterEditable',
    pluginKey: LintPlugin.key,
  }),
  SentenceLensPlugin,
] as const;
