'use client';

import {
  BaseCodeBlockPlugin,
  type Editor,
  type Element,
  RangeApi,
} from 'platejs';
import { BaseLintPlugin, type LintRule } from 'platejs/lint';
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
  const findings = useLintFindingsAt();
  const version = usePluginStore(BaseLintPlugin, 'version');
  const focused = useEditorFocused();
  const readOnly = useEditorReadOnly();
  const editableElement = useEditorEditableElement(editor);
  const primary = findings[0];
  const primaryId = primary?.id;
  const { locked, manualRange } = useEditorSelector(
    (current) => {
      const selection = current.read.selection();
      const currentLint = current.plugin(BaseLintPlugin);
      const currentFindings = currentLint.api.at();
      const range =
        primaryId === undefined ? null : currentLint.api.range(primaryId);
      const lock = current.plugin(BaseLockPlugin);
      const expanded =
        selection !== null &&
        RangeApi.isRange(selection) &&
        !RangeApi.isCollapsed(selection);
      const matchesFinding =
        expanded &&
        currentFindings.some((item) => {
          const itemRange = currentLint.api.range(item.id);

          return itemRange !== null && RangeApi.equals(selection, itemRange);
        });

      return {
        locked: Boolean(lock.installed && range && lock.read.isLocked(range)),
        manualRange: expanded && !matchesFinding,
      };
    },
    {
      equalityFn: (a, b) =>
        a.locked === b.locked && a.manualRange === b.manualRange,
    }
  );
  const [closed, setClosed] = React.useState<Readonly<{
    id: string;
    ruleId: string;
  }> | null>(null);
  const [layoutTick, setLayoutTick] = React.useState(0);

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
    const onFocusOut = () => setClosed(null);
    const editable = editableRef.current;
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
  }, [closed, editableRef, editor, lint]);

  const isOpen =
    primary !== undefined &&
    focused &&
    !readOnly &&
    !manualRange &&
    closed === null;

  useYieldFloatingToolbar(isOpen, {
    dismissOnClose: true,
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
        data-severity={primary.severity}
        data-slot="lint-popover"
        onEscapeKeyDown={() =>
          setClosed({ id: primary.id, ruleId: primary.ruleId })
        }
        onFinalFocus={(event) => event.preventDefault()}
        onInitialFocus={(event) => event.preventDefault()}
        onMouseDown={(event) => event.preventDefault()}
        side="bottom"
      >
        {findings.map((finding, findingIndex) => (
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
              <div className="flex flex-col gap-0.5">
                <p className="text-sm">{finding.message}</p>
                <p className="text-xs text-muted-foreground">
                  {finding.ruleId}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-1">
              {!locked &&
                finding.fixes.map((fix, index) => (
                  <Button
                    key={`${finding.id}:${fix.label ?? ''}:${fix.text}`}
                    onClick={() => lint.update.fix(finding.id, index)}
                    size="sm"
                    variant="secondary"
                  >
                    {fix.label ??
                      (fix.text.trim() === '' ? 'Remove' : fix.text)}
                  </Button>
                ))}
              {!locked && finding.fixes.length > 0 && (
                <Button
                  onClick={() => {
                    if (lint.update.fix(finding.id)) lint.update.move(1);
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
                  onClick={() => lint.api.dismiss(finding.id)}
                  size="sm"
                  variant="ghost"
                >
                  Dismiss
                </Button>
              )}
            </div>
          </div>
        ))}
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
