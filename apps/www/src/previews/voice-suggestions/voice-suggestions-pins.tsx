'use client';

import { cn } from 'cn';
import type { useAuthoredGroups } from 'platejs/authored/react';
import { BaseBoardPlugin } from 'platejs/board';
import type { Editor, useEditorScrollElement } from 'platejs/react';
import * as React from 'react';

import {
  formatVoiceDuration,
  type VoiceNoteRecord,
  type VoiceTarget,
} from './voice-suggestions-engine';
import {
  sameTarget,
  targetKeyOf,
  VoiceMicIcon,
} from './voice-suggestions-shared';

type MeasuredPin = Readonly<{
  left: number;
  target: VoiceTarget;
  top: number;
}>;

export function VoicePinLayer({
  activeTarget,
  authoredGroups,
  editor,
  notesByTarget,
  notesCount,
  onPinSelect,
  scrollElement,
  targets,
}: {
  activeTarget: VoiceTarget | null;
  authoredGroups: ReturnType<typeof useAuthoredGroups>;
  editor: Editor;
  notesByTarget: ReadonlyMap<string, readonly VoiceNoteRecord[]>;
  notesCount: number;
  onPinSelect: (target: VoiceTarget, latestNoteId: string | null) => void;
  scrollElement: ReturnType<typeof useEditorScrollElement>;
  targets: readonly VoiceTarget[];
}) {
  const overlayRef = React.useRef<HTMLDivElement | null>(null);
  const [pins, setPins] = React.useState<readonly MeasuredPin[]>([]);

  // Measure block & board frame anchors relative to the overlay viewport so
  // voice pin pills track their owning block or frame header accurately on scroll.
  React.useLayoutEffect(() => {
    const container = scrollElement;
    const overlay = overlayRef.current;

    if (!container || !overlay) return undefined;

    const measure = () => {
      const overlayRect = overlay.getBoundingClientRect();
      const nextPins: MeasuredPin[] = [];

      for (const target of targets) {
        if (target.kind === 'block') {
          const entry = editor.read.nodes.byId(target.blockId);

          if (!entry) continue;

          const domNode = editor.api.dom.resolveDOMNode(entry.key);

          if (!(domNode instanceof HTMLElement)) continue;

          const rect = domNode.getBoundingClientRect();
          const rightGutterSpace = overlayRect.right - rect.right;
          const top =
            rightGutterSpace >= 120
              ? rect.top - overlayRect.top + 2
              : rect.top - overlayRect.top - 24;

          if (top < 0 || top > overlayRect.height - 20) continue;

          nextPins.push({
            left:
              rightGutterSpace >= 120
                ? rect.right - overlayRect.left + 32
                : Math.max(8, rect.right - overlayRect.left - 110),
            target,
            top: Math.max(4, top),
          });
          continue;
        }

        const boardEntry = editor.read.nodes.byId(target.boardId);

        if (!boardEntry) continue;

        const boardEl = editor.api.dom.resolveDOMNode(boardEntry.key);

        if (!(boardEl instanceof HTMLElement)) continue;

        const boardPlugin = editor.plugin(BaseBoardPlugin);
        const frameShape = boardPlugin.installed
          ? boardPlugin.read.shape(target.frameId)
          : null;
        const frameDom = frameShape
          ? editor.api.dom.resolveDOMNode(frameShape.key)
          : null;
        const anchorEl =
          (frameDom instanceof HTMLElement
            ? (frameDom.querySelector<HTMLElement>('[data-board-frame-name]') ??
              frameDom)
            : null) ??
          boardEl.querySelector<HTMLElement>('[data-board-frame-name]') ??
          boardEl;
        const rect = anchorEl.getBoundingClientRect();
        const top = rect.top - overlayRect.top - 2;

        if (top < -12 || top > overlayRect.height - 16) continue;

        nextPins.push({
          left: Math.min(
            Math.max(12, rect.right - overlayRect.left + 8),
            Math.max(12, overlayRect.width - 116)
          ),
          target,
          top: Math.max(6, top),
        });
      }

      setPins(nextPins);
    };

    const rafId = window.requestAnimationFrame(measure);
    const resizeObserver = new ResizeObserver(measure);
    resizeObserver.observe(container);
    resizeObserver.observe(overlay);
    container.addEventListener('scroll', measure, { passive: true });
    window.addEventListener('resize', measure);

    return () => {
      window.cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      container.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
    };
  }, [authoredGroups, editor, notesCount, scrollElement, targets]);

  return (
    <div
      className="pointer-events-none absolute inset-0 z-20 overflow-hidden"
      data-slot="voice-pin-layer"
      ref={overlayRef}
    >
      {scrollElement &&
        pins.map((pin) => {
          const key = targetKeyOf(pin.target);
          const pinnedNotes = notesByTarget.get(key) ?? [];
          const isArmed = sameTarget(pin.target, activeTarget);

          if (pinnedNotes.length === 0 && !isArmed) return null;

          const latest = pinnedNotes[0];

          return (
            <button
              className={cn(
                'pointer-events-auto absolute inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium shadow-xs backdrop-blur-xs transition-all',
                latest
                  ? 'border-red-500/35 bg-background/95 text-foreground hover:border-red-500'
                  : 'border-border/80 bg-background/90 text-muted-foreground hover:border-red-500/50 hover:text-foreground'
              )}
              data-voice-pin={key}
              key={key}
              onClick={() => onPinSelect(pin.target, latest?.id ?? null)}
              style={{
                left: `${Math.round(pin.left)}px`,
                top: `${Math.round(pin.top)}px`,
              }}
              title={
                latest
                  ? `Play voice note on ${pin.target.label}`
                  : `Record voice note on ${pin.target.label}`
              }
              type="button"
            >
              <VoiceMicIcon
                className={cn(
                  'size-3',
                  latest ? 'text-red-500' : 'text-muted-foreground'
                )}
              />
              {latest ? (
                <>
                  <span>{formatVoiceDuration(latest.durationMs)}</span>
                  {latest.suggestions.length > 0 && (
                    <span className="text-xs text-muted-foreground">
                      · {latest.suggestions.length}{' '}
                      {latest.suggestions.length === 1 ? 'edit' : 'edits'}
                    </span>
                  )}
                </>
              ) : (
                <span>Speak</span>
              )}
            </button>
          );
        })}
    </div>
  );
}
