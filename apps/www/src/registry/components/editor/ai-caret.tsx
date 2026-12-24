'use client';

import { cn } from 'cn';
import { SyncApiPort, SyncApiResolverPort } from 'platejs';
import type { EditorAgent } from 'platejs/ai';
import {
  useEditorAgentCaretGeometry,
  useEditorAgentPresence,
} from 'platejs/ai/react';
import { type Editor, useEditor } from 'platejs/react';
import * as React from 'react';

import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { useUser } from '@/registry/components/editor/user-directory';
import { observeResize } from '@/registry/lib/resize-observer';

const AI_STATE_LABELS: Readonly<Record<string, string>> = {
  idle: 'Online',
  reading: 'Reading',
  thinking: 'Thinking',
  writing: 'Writing',
};

const AI_TOOL_LABELS: Readonly<Record<string, string>> = {
  read_ink: 'Reviewing ink',
};

const LABEL_INSET = 4;

type OptionalSyncApi = Readonly<{
  remoteCursors?: () => ReadonlyArray<Readonly<{ actor: string }>>;
  status?: () => Readonly<{ connection: string }>;
  subscribeRemoteCursors?: (listener: () => void) => () => void;
  subscribeStatus?: (listener: () => void) => () => void;
}>;

const readOptionalSyncApi = (editor: Editor): OptionalSyncApi | null => {
  const sync =
    editor.getPort(SyncApiResolverPort)?.(editor) ??
    editor.getPort(SyncApiPort);

  return (sync as OptionalSyncApi | null | undefined) ?? null;
};

const isSyncCursorActive = (editor: Editor, actor: string): boolean => {
  const syncApi = readOptionalSyncApi(editor);

  if (
    !syncApi?.remoteCursors ||
    syncApi.status?.().connection !== 'connected'
  ) {
    return false;
  }

  return syncApi.remoteCursors().some((cursor) => cursor.actor === actor);
};

const subscribeOptionalSync = (
  editor: Editor,
  listener: () => void
): (() => void) => {
  const syncApi = readOptionalSyncApi(editor);

  if (!syncApi) return () => {};

  const stopCursors = syncApi.subscribeRemoteCursors?.(listener);
  const stopStatus = syncApi.subscribeStatus?.(listener);

  return () => {
    stopCursors?.();
    stopStatus?.();
  };
};

/**
 * Renders a live AI caret and activity status pill for an `EditorAgent` in a
 * solo editor without requiring `SyncPlugin`. Automatically suppresses itself
 * only when the same actor is actively bridged to a connected sync cursor.
 */
export function AiCaret({
  agent,
  className,
  editableRef,
}: {
  readonly agent: EditorAgent | null | undefined;
  readonly className?: string;
  readonly editableRef: React.RefObject<HTMLElement | null>;
}) {
  const editor = useEditor();
  const presence = useEditorAgentPresence(agent);
  const geometry = useEditorAgentCaretGeometry(agent, { editableRef, editor });
  const user = useUser(presence?.actor);
  const labelRef = React.useRef<HTMLSpanElement>(null);
  const [labelSize, setLabelSize] = React.useState({ height: 0, width: 0 });
  const [editableRect, setEditableRect] = React.useState<Readonly<{
    left: number;
    top: number;
    width: number;
  }> | null>(null);

  const actor = presence?.actor ?? '';
  const syncedCursorActive = React.useSyncExternalStore(
    React.useCallback(
      (onChange) => subscribeOptionalSync(editor, onChange),
      [editor]
    ),
    () => (actor ? isSyncCursorActive(editor, actor) : false),
    () => false
  );

  const name = user?.name?.trim() || presence?.actor || 'AI';
  const rawLabel =
    typeof presence?.meta?.label === 'string' &&
    presence.meta.label.trim().length > 0
      ? presence.meta.label.trim()
      : undefined;
  const rawTool =
    typeof presence?.meta?.tool === 'string' ? presence.meta.tool : undefined;
  const statusLabel =
    rawLabel ??
    (rawTool ? AI_TOOL_LABELS[rawTool] : undefined) ??
    (presence ? AI_STATE_LABELS[presence.state] : undefined);
  const iconState =
    presence?.state === 'writing'
      ? 'writing'
      : presence?.state === 'thinking' || presence?.state === 'reading'
        ? 'thinking'
        : 'idle';

  const clipRect =
    presence?.selection && geometry?.visible?.focusRect
      ? geometry.clipRect
      : null;

  React.useLayoutEffect(() => {
    const label = labelRef.current;

    if (!label) return undefined;

    const measure = () => {
      const { height, width } = label.getBoundingClientRect();

      setLabelSize((current) =>
        current.height === height && current.width === width
          ? current
          : { height, width }
      );
    };

    measure();

    return observeResize(label, measure);
  }, [name, statusLabel, clipRect?.width]);

  React.useLayoutEffect(() => {
    const element = editableRef.current;

    if (
      !element ||
      !presence ||
      presence.selection !== null ||
      syncedCursorActive
    ) {
      return undefined;
    }

    const measure = () => {
      const rect = element.getBoundingClientRect();

      if (rect.width <= 0 || rect.height <= 0) {
        setEditableRect(null);

        return;
      }

      setEditableRect((current) =>
        current &&
        current.left === rect.left &&
        current.top === rect.top &&
        current.width === rect.width
          ? current
          : { left: rect.left, top: rect.top, width: rect.width }
      );
    };

    const ownerWindow = element.ownerDocument.defaultView ?? window;

    measure();
    const stopResize = observeResize(element, measure);
    ownerWindow.addEventListener('resize', measure);
    ownerWindow.addEventListener('scroll', measure, {
      capture: true,
      passive: true,
    });

    return () => {
      stopResize();
      ownerWindow.removeEventListener('resize', measure);
      ownerWindow.removeEventListener('scroll', measure, true);
    };
  }, [editableRef, presence, syncedCursorActive]);

  if (!presence || syncedCursorActive) return null;

  if (presence.selection === null) {
    if (!editableRect) return null;

    return (
      <div
        aria-hidden="true"
        className={cn(
          'pointer-events-none fixed flex justify-end p-2',
          className
        )}
        data-ai-caret-overlay=""
        data-slot="ai-caret-overlay"
        style={{
          left: editableRect.left,
          top: editableRect.top,
          width: editableRect.width,
        }}
      >
        <span
          className="inline-flex items-center gap-1 rounded-full border border-editor-primary/30 bg-[color-mix(in_oklab,var(--editor-primary,_var(--primary))_16%,var(--background))] px-2 py-0.5 text-xs font-medium text-foreground shadow-xs"
          data-ai-actor={presence.actor}
          data-ai-caret-pill=""
          data-ai-state={presence.state}
          data-slot="ai-caret-pill"
        >
          <PlateAiIcon
            aria-hidden
            className="size-3 shrink-0"
            state={iconState}
          />
          <span className="truncate">{name}</span>
          {statusLabel && (
            <span className="shrink-0" data-ai-caret-status="">
              · {statusLabel}
            </span>
          )}
        </span>
      </div>
    );
  }

  if (!clipRect || !geometry?.focusRect) return null;

  const { focusRect } = geometry;
  const caretTop = focusRect.top - clipRect.top;
  const caretLeft = focusRect.left - clipRect.left;
  const caretHeight = Math.max(focusRect.height, 16);
  const labelAbove = caretTop >= labelSize.height;
  const labelLeft = Math.min(
    Math.max(caretLeft, LABEL_INSET),
    Math.max(LABEL_INSET, clipRect.width - labelSize.width - LABEL_INSET)
  );

  return (
    <div
      aria-hidden="true"
      className={cn('pointer-events-none fixed overflow-hidden', className)}
      data-ai-caret-overlay=""
      data-slot="ai-caret-overlay"
      style={{
        height: clipRect.height,
        left: clipRect.left,
        top: clipRect.top,
        width: clipRect.width,
      }}
    >
      <span
        className="absolute w-0.5 bg-editor-primary"
        data-ai-actor={presence.actor}
        data-ai-caret=""
        data-ai-state={presence.state}
        data-slot="ai-caret"
        style={{
          height: caretHeight,
          left: caretLeft,
          top: caretTop,
        }}
      />
      <span
        ref={labelRef}
        className={cn(
          'absolute inline-flex items-center gap-1 truncate border border-editor-primary/30 bg-[color-mix(in_oklab,var(--editor-primary,_var(--primary))_16%,var(--background))] px-1.5 py-0.5 text-xs font-medium text-foreground',
          labelAbove
            ? 'rounded-t-sm [border-bottom-right-radius:var(--radius-sm)]'
            : 'rounded-b-sm [border-top-right-radius:var(--radius-sm)]'
        )}
        data-ai-actor={presence.actor}
        data-ai-caret-label=""
        data-ai-state={presence.state}
        data-slot="ai-caret-label"
        style={{
          left: labelLeft,
          maxWidth: clipRect.width - 2 * LABEL_INSET,
          top: labelAbove
            ? caretTop - labelSize.height
            : caretTop + caretHeight,
        }}
      >
        <PlateAiIcon
          aria-hidden
          className="size-3 shrink-0"
          state={iconState}
        />
        <span className="truncate">{name}</span>
        {statusLabel && (
          <span className="shrink-0" data-ai-caret-status="">
            · {statusLabel}
          </span>
        )}
      </span>
    </div>
  );
}
