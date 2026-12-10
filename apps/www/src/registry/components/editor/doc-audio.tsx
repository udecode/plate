'use client';

import { cn } from 'cn';
import {
  AudioLinesIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  MicIcon,
  PauseIcon,
  PlayIcon,
  ShieldCheckIcon,
  SquareIcon,
  UsersIcon,
} from 'lucide-react';
import {
  type EditorDocumentValue,
  ElementApi,
  PLUGINS,
  type SpeculativeLane,
  type SpeculativeLaneSnapshot,
  TextApi,
  createSpeculativeDecorationSource,
  openSpeculativeLane,
} from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import {
  type DocAudioMode,
  type DocAudioPlaybackManifest,
  type DocAudioVoiceStyle,
  type DocAudioVttCue,
  type DocSpeechBlock,
  type VoiceDictationAction,
  DOC_AUDIO_VOICE_STYLES,
  buildDocAudioCuesFromSegments,
  buildDocAudioVtt,
  clampDocAudioSpeed,
  findActiveAudioCue,
  parseDocAudioVtt,
  parseVoiceDictationInput,
  planAudioOverviewScript,
  sanitizeAudioButtonProps,
  summarizeSpeechBlocks,
} from 'platejs/doc-audio';
import { BaseLockPlugin } from 'platejs/lock';
import {
  type Editor,
  type EditorElementProps,
  EditorElement,
  definePlugin,
  toReactPlugin,
  useEditor,
  useEditorReadOnly,
  usePluginStore,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

import {
  BaseAudioButtonPlugin,
  BaseDocAudioPlugin,
  DOC_AUDIO_SPECULATIVE_LANE_PREFIX,
  extractAcceptedDocSpeechBlocks,
} from './doc-audio-plugin';

export const AudioButtonPlugin = toReactPlugin(BaseAudioButtonPlugin);
export const DocAudioPlugin = toReactPlugin(BaseDocAudioPlugin);

const SPEED_PRESETS = [0.75, 1, 1.25, 1.5, 2] as const;

interface SpeechRecognitionAlternativeLike {
  readonly transcript: string;
}

interface SpeechRecognitionResultLike {
  readonly 0?: SpeechRecognitionAlternativeLike;
  readonly isFinal: boolean;
}

interface SpeechRecognitionEventLike {
  readonly resultIndex: number;
  readonly results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionLike {
  addEventListener?: (
    type: string,
    listener: (event: unknown) => void,
    options?: { readonly once?: boolean; readonly signal?: AbortSignal }
  ) => void;
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onend: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

const getSpeechRecognitionCtor = (): SpeechRecognitionCtor | null => {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
};

const formatDurationShort = (ms: number): string => {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
};

const canDictateAtSelection = (
  editor: Editor
): { ok: true } | { ok: false; reason: string } => {
  const selection = editor.read.selection();
  if (!selection) {
    return {
      ok: false,
      reason: 'Place your cursor inside the document before dictating.',
    };
  }
  const authored = editor.plugin(AuthoredPlugin);
  if (authored.installed) {
    const viewMode = (
      authored.api as { getView?: () => { mode?: string } }
    ).getView?.();
    if (
      viewMode?.mode === 'preview' ||
      viewMode?.mode === 'accepted' ||
      viewMode?.mode === 'original'
    ) {
      return {
        ok: false,
        reason: 'Dictation is disabled in Authored preview mode.',
      };
    }
  }
  const lock = editor.plugin(BaseLockPlugin);
  if (lock.installed) {
    const isLocked = (
      lock.read as { isLocked?: (path?: readonly number[]) => boolean }
    ).isLocked?.(selection.focus.path);
    if (isLocked) {
      return { ok: false, reason: 'Selected block is locked.' };
    }
  }
  return { ok: true };
};

/**
 * Applies a parsed list of Google Docs-style voice dictation actions once through
 * the originating view's canonical transaction API, honoring locks and suggest mode.
 */
export function applyVoiceDictationActions(
  editor: Editor,
  actions: readonly VoiceDictationAction[]
): {
  readonly applied: number;
  readonly control?: 'pause' | 'stop';
  readonly error?: string;
} {
  if (!editor.read.selection()) {
    const blocks = editor.read.children();
    const lastIdx = blocks.length - 1;
    const lastBlock = blocks[lastIdx];
    if (
      lastIdx >= 0 &&
      ElementApi.isElement(lastBlock) &&
      lastBlock.children.length > 0
    ) {
      const lastChildIdx = lastBlock.children.length - 1;
      const lastChild = lastBlock.children[lastChildIdx];
      if (TextApi.isText(lastChild)) {
        editor.update.selection.set({
          offset: lastChild.text.length,
          path: [lastIdx, lastChildIdx],
        });
      }
    }
  }

  const guard = canDictateAtSelection(editor);
  if (!guard.ok) {
    return { applied: 0, error: guard.reason };
  }

  let applied = 0;
  let control: 'pause' | 'stop' | undefined;

  for (const action of actions) {
    if (action.kind === 'control') {
      control = action.command;
      applied += 1;
      break;
    }

    if (action.kind === 'undo') {
      const historyApi = (editor as unknown as { undo?: () => void }).undo;
      if (typeof historyApi === 'function') {
        historyApi();
        applied += 1;
      }
      continue;
    }

    const postGuard = canDictateAtSelection(editor);
    if (!postGuard.ok) {
      return { applied, error: postGuard.reason };
    }

    if (action.kind === 'insert-text') {
      const sel = editor.read.selection();
      let prefix = '';
      if (sel) {
        const leaf = editor.read.nodes.get(sel.focus.path)?.[0];
        if (TextApi.isText(leaf) && sel.focus.offset > 0) {
          const prevChar = leaf.text[sel.focus.offset - 1];
          if (prevChar && !/\s/.test(prevChar)) {
            prefix = ' ';
          }
        }
      }
      editor.update.text.insert(`${prefix}${action.text}`);
      applied += 1;
      continue;
    }

    if (action.kind === 'punctuation') {
      editor.update.text.insert(action.text);
      applied += 1;
      continue;
    }

    if (action.kind === 'new-paragraph') {
      editor.update.break.insert();
      applied += 1;
      continue;
    }

    if (action.kind === 'new-line') {
      editor.update.break.insertSoft();
      applied += 1;
      continue;
    }

    if (action.kind === 'delete-last-word') {
      const sel = editor.read.selection();
      if (sel) {
        const leaf = editor.read.nodes.get(sel.focus.path)?.[0];
        if (TextApi.isText(leaf) && sel.focus.offset > 0) {
          const before = leaf.text.slice(0, sel.focus.offset);
          const match = /(\s*\S+)\s*$/.exec(before);
          const charsToDelete = match ? match[0].length : 0;
          if (charsToDelete > 0) {
            for (let i = 0; i < charsToDelete; i++) {
              editor.update.text.deleteBackward({ unit: 'character' });
            }
            applied += 1;
          }
        }
      }
      continue;
    }

    if (action.kind === 'toggle-mark') {
      const markKey = action.mark;
      const currentMarks = editor.read.marks?.() ?? {};
      if ((currentMarks as Record<string, unknown>)[markKey]) {
        editor.update.marks.remove(markKey);
      } else {
        editor.update.marks.add(markKey, true);
      }
      applied += 1;
      continue;
    }

    if (action.kind === 'set-block') {
      const sel = editor.read.selection();
      if (!sel || sel.focus.path.length === 0) continue;
      const firstIndex = sel.focus.path[0];
      if (typeof firstIndex !== 'number') continue;
      const topPath = [firstIndex];
      const topNode = editor.read.nodes.get(topPath)?.[0];
      if (!ElementApi.isElement(topNode)) continue;
      if (action.blockType === 'p') {
        editor.update.nodes.set(
          { listStyleType: undefined, type: PLUGINS.paragraph },
          { at: topPath }
        );
      } else if (
        action.blockType === 'h1' ||
        action.blockType === 'h2' ||
        action.blockType === 'h3'
      ) {
        const level = Number(action.blockType[1]);
        editor.update.nodes.set(
          { level, type: PLUGINS.heading },
          { at: topPath }
        );
      } else if (action.blockType === 'ul' || action.blockType === 'ol') {
        editor.update.nodes.set(
          {
            indent: 1,
            listStyleType: action.blockType === 'ul' ? 'disc' : 'decimal',
            type: PLUGINS.paragraph,
          },
          { at: topPath }
        );
      }
      applied += 1;
    }
  }

  return { applied, ...(control ? { control } : {}) };
}

/**
 * Interactive inline `audioButton` pill rendered inside Plate paragraphs.
 * Stores intent only (`label`, `mode`, `targetTabId`, `voiceStyle`, `speed`)
 * and dispatches playback to the view's `DocAudioPlugin` controller.
 */
export function AudioButtonElement(
  props: EditorElementProps<typeof AudioButtonPlugin>
) {
  const editor = useEditor();
  const playbackStatus = usePluginStore(DocAudioPlugin, 'status');
  const requestPlay = usePluginStore(DocAudioPlugin, 'requestPlay');
  const sanitized = sanitizeAudioButtonProps(props.element);
  const isPlayingThis =
    playbackStatus === 'playing' &&
    requestPlay?.mode === sanitized.mode &&
    (requestPlay?.targetTabId ?? undefined) ===
      (sanitized.targetTabId ?? undefined) &&
    requestPlay?.label === sanitized.label;

  const modeLabel =
    sanitized.mode === 'overview'
      ? '2-Speaker'
      : sanitized.mode === 'read-aloud'
        ? 'Read aloud'
        : 'Summary';

  return (
    <EditorElement
      {...props}
      as="span"
      className="group/selected mx-0.5 inline-flex align-baseline"
      data-slot="audio-button"
    >
      <button
        className={cn(
          'inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border border-border bg-background px-2.5 py-0.5 text-xs font-medium text-foreground shadow-2xs transition-colors hover:bg-accent group-data-[editor-selected=true]/selected:ring-2 group-data-[editor-selected=true]/selected:ring-ring group-data-[editor-selected=true]/selected:ring-offset-1',
          isPlayingThis &&
            'border-amber-500/60 bg-amber-50 text-amber-950 dark:bg-amber-950/40 dark:text-amber-100'
        )}
        contentEditable={false}
        data-mode={sanitized.mode}
        data-playing={isPlayingThis ? 'true' : 'false'}
        data-slot="audio-button-trigger"
        data-target-tab-id={sanitized.targetTabId}
        type="button"
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          editor.plugin(BaseDocAudioPlugin).api.requestPlayback(sanitized);
        }}
      >
        <span className="inline-flex size-4 items-center justify-center rounded-full bg-primary text-primary-foreground">
          {isPlayingThis ? (
            <PauseIcon className="size-2.5" />
          ) : (
            <PlayIcon className="size-2.5 fill-current" />
          )}
        </span>
        <span>{sanitized.label}</span>
        <span className="rounded bg-muted px-1 py-0.5 font-mono text-xs text-muted-foreground">
          {modeLabel}
        </span>
      </button>
      {props.children}
    </EditorElement>
  );
}

export interface DocAudioPlayerTabOption {
  readonly id: string;
  readonly label: string;
}

export interface DocAudioSynthesizeResult {
  readonly authHeader?: string;
  readonly manifest: DocAudioPlaybackManifest;
  readonly vtt?: string;
}

export interface DocAudioPlayerProps {
  readonly className?: string;
  /**
   * When true, enforces CloudSafe local-only speech: Web Speech refuses remote
   * browser voices (`voice.localService !== true`) and cloud synthesis is blocked.
   */
  readonly cloudSafePrivate?: boolean;
  /** Optional custom document snapshot (e.g. audience-redacted projection). */
  readonly documentSnapshot?: EditorDocumentValue;
  /** Optional Pro Worker synthesis hook returning an authenticated manifest. */
  readonly onSynthesize?: (params: {
    readonly mode: DocAudioMode;
    readonly speed: number;
    readonly tabId: string | null;
    readonly voiceStyle: DocAudioVoiceStyle;
  }) => Promise<DocAudioSynthesizeResult>;
  /** Optional callback to switch active tab when an AudioButton targets another tab. */
  readonly onSelectTab?: (tabId: string) => void;
  readonly tabs?: readonly DocAudioPlayerTabOption[];
  readonly targetTabId?: string | null;
}

/**
 * Tab-aware Document Audio Player (`Listen to this tab`, `Summary`, and
 * `2-Speaker Overview`) with real utterance/VTT paragraph-synced highlighting
 * and CloudSafe `localService` browser voice enforcement.
 */
export function DocAudioPlayer({
  className,
  cloudSafePrivate = false,
  documentSnapshot,
  onSelectTab,
  onSynthesize,
  tabs,
  targetTabId,
}: DocAudioPlayerProps) {
  const editor = useEditor();
  const requestPlay = usePluginStore(DocAudioPlugin, 'requestPlay');
  const requestToken = usePluginStore(DocAudioPlugin, 'requestToken');

  const [mode, setMode] = React.useState<DocAudioMode>('read-aloud');
  const [voiceStyle, setVoiceStyle] =
    React.useState<DocAudioVoiceStyle>('narrator');
  const [speed, setSpeed] = React.useState<number>(1);
  const [tabSelection, setTabSelection] = React.useState<{
    readonly prop: string | null | undefined;
    readonly value: string | null;
  }>({ prop: targetTabId, value: targetTabId ?? null });
  const selectedTabId =
    tabSelection.prop === targetTabId
      ? tabSelection.value
      : (targetTabId ?? null);
  const setSelectedTabId = React.useCallback(
    (next: string | null) => {
      setTabSelection({ prop: targetTabId, value: next });
    },
    [targetTabId]
  );
  const [cues, setCues] = React.useState<readonly DocAudioVttCue[]>([]);
  const [activeIndex, setActiveIndex] = React.useState<number>(-1);
  const [status, setStatus] = React.useState<'idle' | 'paused' | 'playing'>(
    'idle'
  );
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);
  const [lastVtt, setLastVtt] = React.useState<string>('');

  const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const audioRef = React.useRef<HTMLAudioElement | null>(null);
  const utteranceRef = React.useRef<SpeechSynthesisUtterance | null>(null);
  const listenerAbortRef = React.useRef<AbortController | null>(null);
  const blobUrlsRef = React.useRef<string[]>([]);
  const lastRequestTokenRef = React.useRef<number>(requestToken);
  const runIdRef = React.useRef<number>(0);

  const cleanupPlayback = React.useCallback(() => {
    runIdRef.current += 1;
    listenerAbortRef.current?.abort();
    listenerAbortRef.current = null;
    utteranceRef.current = null;
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore unavailable speechSynthesis errors in restricted sandboxes
      }
    }
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.src = '';
      audioRef.current = null;
    }
    for (const url of blobUrlsRef.current) {
      URL.revokeObjectURL(url);
    }
    blobUrlsRef.current = [];
  }, []);

  React.useEffect(
    () => () => {
      cleanupPlayback();
      editor.plugin(BaseDocAudioPlugin).api.clearActiveCue();
    },
    [cleanupPlayback, editor]
  );

  const buildLocalCues = React.useCallback(
    (
      nextMode: DocAudioMode,
      nextTabId: string | null,
      nextSpeed: number
    ): readonly DocAudioVttCue[] => {
      const mountedRoot = editor.read.view.root() ?? 'main';
      const snapshot: EditorDocumentValue =
        documentSnapshot ?? editor.read.value();
      const hasMultiRootSnapshot = Boolean(
        snapshot &&
        typeof snapshot === 'object' &&
        'roots' in snapshot &&
        snapshot.roots &&
        Object.keys(snapshot.roots).length > 0
      );

      const blocks: readonly DocSpeechBlock[] = extractAcceptedDocSpeechBlocks(
        snapshot,
        {
          ...(hasMultiRootSnapshot
            ? { tabId: nextTabId }
            : { rootKeys: [mountedRoot] }),
          speed: nextSpeed,
        }
      );
      if (blocks.length === 0) return [];

      if (nextMode === 'overview') {
        const turns = planAudioOverviewScript(blocks, { speed: nextSpeed });
        return buildDocAudioCuesFromSegments(
          turns.map((turn) => ({
            blockId: turn.sourceBlockIds[0] ?? turn.turnId,
            durationMs: turn.estimatedDurationMs,
            rootKey: turn.rootKey,
            sourceBlockIds: turn.sourceBlockIds,
            speaker: turn.speaker,
            speakerName: turn.speakerName,
            text: turn.text,
          }))
        );
      }

      const activeBlocks =
        nextMode === 'summary' ? summarizeSpeechBlocks(blocks) : blocks;
      return buildDocAudioCuesFromSegments(
        activeBlocks.map((block) => ({
          blockId: block.blockId,
          durationMs: block.estimatedDurationMs,
          rootKey: block.rootKey,
          sourceBlockIds: [block.blockId],
          text: block.text,
        }))
      );
    },
    [documentSnapshot, editor]
  );

  const highlightCue = React.useCallback(
    (
      cue: DocAudioVttCue | null,
      index: number,
      nextStatus: 'idle' | 'paused' | 'playing'
    ) => {
      setActiveIndex(index);
      setStatus(nextStatus);
      const { api } = editor.plugin(BaseDocAudioPlugin);
      if (!cue || nextStatus === 'idle') {
        api.clearActiveCue();
        return;
      }
      api.setActiveCue({
        blockIds:
          cue.sourceBlockIds.length > 0 ? cue.sourceBlockIds : [cue.blockId],
        cueIndex: index,
        rootKey: cue.rootKey,
        status: nextStatus,
      });
    },
    [editor]
  );

  const playCueAtIndex = React.useCallback(
    function playCueStep(
      list: readonly DocAudioVttCue[],
      index: number,
      nextSpeed: number,
      runId: number
    ) {
      if (runId !== runIdRef.current) return;
      const cue = list[index];
      if (index < 0 || !cue) {
        highlightCue(null, -1, 'idle');
        return;
      }

      highlightCue(cue, index, 'playing');

      const hasSpeechApi =
        typeof window !== 'undefined' &&
        'speechSynthesis' in window &&
        typeof SpeechSynthesisUtterance !== 'undefined';

      if (hasSpeechApi) {
        const voices = window.speechSynthesis.getVoices();
        const localVoices = voices.filter((v) => v.localService);
        if (cloudSafePrivate && localVoices.length === 0) {
          setErrorMessage(
            'CloudSafe local-only mode blocked playback: no local browser speech voice is available.'
          );
          highlightCue(null, -1, 'idle');
          return;
        }
        const chosenVoice = cloudSafePrivate
          ? localVoices[cue.speaker === 'analyst' ? localVoices.length - 1 : 0]
          : voices[
              cue.speaker === 'analyst' ? Math.min(1, voices.length - 1) : 0
            ];

        if (chosenVoice) {
          try {
            const synth = window.speechSynthesis;
            const effectiveSpeed = clampDocAudioSpeed(nextSpeed);
            const utterance = new SpeechSynthesisUtterance(cue.text);
            utterance.rate = effectiveSpeed;
            utterance.pitch = cue.speaker === 'analyst' ? 1.08 : 0.96;
            utterance.voice = chosenVoice;
            let settled = false;
            let started = false;
            let hasBoundary = false;
            let observedSpeaking = false;
            let idleSince: number | null = null;
            const spokenAt = Date.now();
            let startedAt = spokenAt;
            let lastProgressAt = spokenAt;
            let lastCheckAt = spokenAt;
            const noBoundaryCeilingMs = Math.max(
              20_000,
              Math.round((cue.endMs - cue.startMs) * 4) + 10_000,
              Math.round((cue.text.length * 300) / effectiveSpeed) + 10_000
            );
            const clearWatchdog = () => {
              if (timerRef.current !== null) {
                clearTimeout(timerRef.current);
                timerRef.current = null;
              }
            };
            const onBoundary = () => {
              if (settled || runId !== runIdRef.current) return;
              const now = Date.now();
              if (!started) {
                started = true;
                startedAt = now;
              }
              hasBoundary = true;
              lastProgressAt = now;
              lastCheckAt = now;
              observedSpeaking ||= synth.speaking;
              idleSince = null;
            };
            const advance = () => {
              if (settled || runId !== runIdRef.current) return;
              settled = true;
              clearWatchdog();
              utterance.removeEventListener('boundary', onBoundary);
              if (utteranceRef.current === utterance) {
                utteranceRef.current = null;
              }
              playCueStep(list, index + 1, nextSpeed, runId);
            };
            const scheduleWatchdog = (delayMs: number) => {
              clearWatchdog();
              timerRef.current = setTimeout(checkWatchdog, delayMs);
            };
            const checkWatchdog = () => {
              if (settled || runId !== runIdRef.current) return;
              const now = Date.now();
              const delta = Math.max(0, now - lastCheckAt);
              lastCheckAt = now;
              if (synth.speaking) {
                observedSpeaking = true;
              }
              if (!started) {
                if (
                  (synth.speaking || synth.pending) &&
                  now - spokenAt < 12_000
                ) {
                  scheduleWatchdog(1000);
                  return;
                }
                advance();
                return;
              }
              if (synth.paused) {
                startedAt += delta;
                lastProgressAt += delta;
                idleSince = null;
                scheduleWatchdog(2000);
                return;
              }
              if (observedSpeaking && !synth.speaking && !synth.pending) {
                if (idleSince === null) {
                  idleSince = now;
                  scheduleWatchdog(1500);
                  return;
                }
                if (now - idleSince >= 1500) {
                  advance();
                  return;
                }
                scheduleWatchdog(1500 - (now - idleSince));
                return;
              }
              idleSince = null;
              if (hasBoundary) {
                const sinceBoundary = now - lastProgressAt;
                if (sinceBoundary >= 15_000) {
                  advance();
                  return;
                }
                scheduleWatchdog(Math.min(2000, 15_000 - sinceBoundary));
                return;
              }
              const elapsed = now - startedAt;
              if (elapsed >= noBoundaryCeilingMs) {
                advance();
                return;
              }
              scheduleWatchdog(Math.min(2000, noBoundaryCeilingMs - elapsed));
            };
            const fallbackDurationMs = Math.min(
              4500,
              Math.max(1200, Math.round(cue.endMs - cue.startMs))
            );
            const fallbackOnError = () => {
              if (settled || runId !== runIdRef.current) return;
              clearWatchdog();
              timerRef.current = setTimeout(advance, fallbackDurationMs);
            };
            listenerAbortRef.current?.abort();
            const controller = new AbortController();
            listenerAbortRef.current = controller;
            // Retain active utterance so Chromium does not GC it before `end`.
            utteranceRef.current = utterance;
            utterance.addEventListener(
              'start',
              () => {
                if (settled || runId !== runIdRef.current) return;
                const now = Date.now();
                started = true;
                startedAt = now;
                lastProgressAt = now;
                lastCheckAt = now;
                observedSpeaking ||= synth.speaking;
                idleSince = null;
                scheduleWatchdog(2000);
              },
              { once: true, signal: controller.signal }
            );
            utterance.addEventListener('boundary', onBoundary, {
              signal: controller.signal,
            });
            utterance.addEventListener('end', advance, {
              once: true,
              signal: controller.signal,
            });
            utterance.addEventListener('error', fallbackOnError, {
              once: true,
              signal: controller.signal,
            });
            if (synth.speaking || synth.pending) {
              synth.cancel();
            }
            synth.speak(utterance);
            scheduleWatchdog(4000);
            return;
          } catch {
            // Fall through to deterministic timer when speechSynthesis throws
          }
        }
      }

      if (cloudSafePrivate && hasSpeechApi) {
        setErrorMessage(
          'CloudSafe local-only mode blocked playback: no local browser speech voice is available.'
        );
        highlightCue(null, -1, 'idle');
        return;
      }

      const durationMs = Math.min(
        4500,
        Math.max(850, Math.round(cue.endMs - cue.startMs))
      );
      timerRef.current = setTimeout(() => {
        playCueStep(list, index + 1, nextSpeed, runId);
      }, durationMs);
    },
    [cloudSafePrivate, highlightCue]
  );

  const startPlayback = React.useCallback(
    async (overrides?: {
      readonly mode?: DocAudioMode;
      readonly speed?: number;
      readonly startIndex?: number;
      readonly tabId?: string | null;
      readonly voiceStyle?: DocAudioVoiceStyle;
    }) => {
      cleanupPlayback();
      setErrorMessage(null);

      const nextMode = overrides?.mode ?? mode;
      const nextSpeed = clampDocAudioSpeed(overrides?.speed ?? speed);
      const nextVoice = overrides?.voiceStyle ?? voiceStyle;
      const nextTabId =
        overrides?.tabId !== undefined ? overrides.tabId : selectedTabId;
      const startIndex = overrides?.startIndex ?? 0;

      if (nextMode !== mode) setMode(nextMode);
      if (nextSpeed !== speed) setSpeed(nextSpeed);
      if (nextVoice !== voiceStyle) setVoiceStyle(nextVoice);
      if (nextTabId !== selectedTabId) {
        setSelectedTabId(nextTabId);
        if (nextTabId && onSelectTab) onSelectTab(nextTabId);
      }

      const runId = runIdRef.current;

      if (onSynthesize && !cloudSafePrivate) {
        try {
          const result = await onSynthesize({
            mode: nextMode,
            speed: nextSpeed,
            tabId: nextTabId,
            voiceStyle: nextVoice,
          });
          if (runId !== runIdRef.current) return;
          const headers = result.authHeader
            ? { Authorization: result.authHeader }
            : undefined;
          let vttText = result.vtt ?? '';
          if (!vttText && result.manifest.vttPath) {
            const vttRes = await fetch(result.manifest.vttPath, { headers });
            if (!vttRes.ok) {
              throw new Error(`Audio caption fetch failed (${vttRes.status})`);
            }
            vttText = await vttRes.text();
          }
          const parsedCues = parseDocAudioVtt(vttText);
          setCues(parsedCues);
          setLastVtt(vttText);

          const firstSeg =
            result.manifest.segments[startIndex] ?? result.manifest.segments[0];
          if (firstSeg) {
            const audioRes = await fetch(firstSeg.audioPath, { headers });
            if (!audioRes.ok) {
              throw new Error(`Audio stream fetch failed (${audioRes.status})`);
            }
            const blob = await audioRes.blob();
            if (runId !== runIdRef.current) return;
            const blobUrl = URL.createObjectURL(blob);
            blobUrlsRef.current.push(blobUrl);
            const audio = new Audio(blobUrl);
            audio.playbackRate = nextSpeed;
            audioRef.current = audio;
            const onTimeUpdate = () => {
              const currentMs = audio.currentTime * 1000;
              const matched = findActiveAudioCue(parsedCues, currentMs);
              if (matched) {
                const idx = parsedCues.indexOf(matched);
                highlightCue(matched, idx, 'playing');
              }
            };
            const onEnded = () => {
              audio.removeEventListener('timeupdate', onTimeUpdate);
              highlightCue(null, -1, 'idle');
            };
            listenerAbortRef.current?.abort();
            const controller = new AbortController();
            listenerAbortRef.current = controller;
            audio.addEventListener('timeupdate', onTimeUpdate, {
              signal: controller.signal,
            });
            audio.addEventListener('ended', onEnded, {
              once: true,
              signal: controller.signal,
            });
            highlightCue(parsedCues[startIndex] ?? null, startIndex, 'playing');
            await audio.play();
            return;
          }
        } catch (error) {
          setErrorMessage(
            error instanceof Error ? error.message : 'Audio synthesis failed.'
          );
          highlightCue(null, -1, 'idle');
          return;
        }
      }

      const localCues = buildLocalCues(nextMode, nextTabId, nextSpeed);
      if (localCues.length === 0) {
        setErrorMessage('No readable text in the selected tab.');
        highlightCue(null, -1, 'idle');
        return;
      }
      setCues(localCues);
      setLastVtt(buildDocAudioVtt(localCues));
      playCueAtIndex(localCues, startIndex, nextSpeed, runId);
    },
    [
      buildLocalCues,
      cleanupPlayback,
      cloudSafePrivate,
      highlightCue,
      mode,
      onSelectTab,
      onSynthesize,
      playCueAtIndex,
      selectedTabId,
      setSelectedTabId,
      speed,
      voiceStyle,
    ]
  );

  // Respond to inline <AudioButtonElement> clicks via BaseDocAudioPlugin viewStore
  React.useEffect(() => {
    if (requestToken === lastRequestTokenRef.current || !requestPlay) {
      return;
    }
    lastRequestTokenRef.current = requestToken;
    void startPlayback({
      mode: requestPlay.mode,
      speed: requestPlay.speed ?? 1,
      startIndex: 0,
      tabId: requestPlay.targetTabId ?? null,
      voiceStyle: requestPlay.voiceStyle ?? 'narrator',
    });
  }, [requestPlay, requestToken, startPlayback]);

  const stopPlayback = React.useCallback(() => {
    cleanupPlayback();
    highlightCue(null, -1, 'idle');
  }, [cleanupPlayback, highlightCue]);

  const togglePlayPause = React.useCallback(() => {
    if (status === 'playing') {
      cleanupPlayback();
      const currentCue = activeIndex >= 0 ? (cues[activeIndex] ?? null) : null;
      highlightCue(currentCue, activeIndex, 'paused');
      return;
    }
    if (status === 'paused' && cues.length > 0 && activeIndex >= 0) {
      playCueAtIndex(cues, activeIndex, speed, runIdRef.current);
      return;
    }
    void startPlayback();
  }, [
    activeIndex,
    cleanupPlayback,
    cues,
    highlightCue,
    playCueAtIndex,
    speed,
    startPlayback,
    status,
  ]);

  const stepCue = React.useCallback(
    (delta: -1 | 1) => {
      if (cues.length === 0) return;
      const nextIdx = Math.max(
        0,
        Math.min(cues.length - 1, activeIndex + delta)
      );
      cleanupPlayback();
      playCueAtIndex(cues, nextIdx, speed, runIdRef.current);
    },
    [activeIndex, cleanupPlayback, cues, playCueAtIndex, speed]
  );

  const totalDurationMs = cues.at(-1)?.endMs ?? 0;
  const activeCue = activeIndex >= 0 ? (cues[activeIndex] ?? null) : null;

  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-1.5 rounded-lg border border-border bg-background/95 px-2.5 py-1.5 text-xs shadow-2xs',
        className
      )}
      data-mode={mode}
      data-slot="doc-audio-player"
      data-status={status}
    >
      <Button
        aria-label={status === 'playing' ? 'Pause audio' : 'Listen to this tab'}
        className="h-7 gap-1.5 px-2.5 text-xs"
        data-slot="doc-audio-play"
        size="sm"
        variant={status === 'playing' ? 'default' : 'outline'}
        onClick={togglePlayPause}
      >
        {status === 'playing' ? (
          <PauseIcon className="size-3.5" />
        ) : (
          <AudioLinesIcon className="size-3.5" />
        )}
        <span>
          {status === 'playing'
            ? 'Pause'
            : mode === 'overview'
              ? 'Play Overview'
              : mode === 'summary'
                ? 'Play Summary'
                : 'Listen'}
        </span>
      </Button>

      {status !== 'idle' ? (
        <>
          <Button
            aria-label="Previous cue"
            className="size-7 p-0"
            disabled={activeIndex <= 0}
            size="sm"
            variant="ghost"
            onClick={() => stepCue(-1)}
          >
            <ChevronLeftIcon className="size-3.5" />
          </Button>
          <Button
            aria-label="Next cue"
            className="size-7 p-0"
            disabled={activeIndex >= cues.length - 1}
            size="sm"
            variant="ghost"
            onClick={() => stepCue(1)}
          >
            <ChevronRightIcon className="size-3.5" />
          </Button>
          <Button
            aria-label="Stop audio"
            className="size-7 p-0"
            size="sm"
            variant="ghost"
            onClick={stopPlayback}
          >
            <SquareIcon className="size-3" />
          </Button>
        </>
      ) : null}

      <div
        className="flex items-center rounded-md border border-border bg-muted/40 p-0.5"
        role="group"
        aria-label="Audio mode"
      >
        {(
          [
            ['read-aloud', 'Tab'],
            ['summary', 'Summary'],
            ['overview', '2-Speaker'],
          ] as const
        ).map(([m, label]) => (
          <button
            key={m}
            className={cn(
              'cursor-pointer rounded px-2 py-0.5 text-[11px] font-medium transition-colors',
              mode === m
                ? 'bg-background text-foreground shadow-2xs'
                : 'text-muted-foreground hover:text-foreground'
            )}
            data-slot={`doc-audio-mode-${m}`}
            type="button"
            onClick={() => {
              setMode(m);
              if (status === 'playing') {
                void startPlayback({ mode: m, startIndex: 0 });
              }
            }}
          >
            {label}
          </button>
        ))}
      </div>

      {tabs && tabs.length > 0 ? (
        <Select
          value={selectedTabId ?? '__all__'}
          onValueChange={(value) => {
            if (!value) return;
            const next = value === '__all__' ? null : value;
            setSelectedTabId(next);
            if (next && onSelectTab) onSelectTab(next);
          }}
        >
          <SelectTrigger
            aria-label="Audio target tab"
            className="h-7 gap-1 px-2 text-[11px] data-[size=sm]:h-7"
            size="sm"
          >
            <SelectValue>
              {selectedTabId
                ? (tabs.find((tab) => tab.id === selectedTabId)?.label ??
                  'All visible tabs')
                : 'All visible tabs'}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem className="text-xs" value="__all__">
              All visible tabs
            </SelectItem>
            {tabs.map((tab) => (
              <SelectItem className="text-xs" key={tab.id} value={tab.id}>
                {tab.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}

      <Select
        value={String(speed)}
        onValueChange={(value) => {
          if (!value) return;
          setSpeed(clampDocAudioSpeed(Number(value)));
        }}
      >
        <SelectTrigger
          aria-label="Playback speed"
          className="h-7 gap-1 px-1.5 font-mono text-[11px] data-[size=sm]:h-7"
          size="sm"
        >
          <SelectValue>{speed}x</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {SPEED_PRESETS.map((s) => (
            <SelectItem className="font-mono text-xs" key={s} value={String(s)}>
              {s}x
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      <Popover>
        <PopoverTrigger asChild>
          <Button
            className="h-7 gap-1 px-2 text-[11px]"
            data-slot="doc-audio-cues-trigger"
            size="sm"
            variant="ghost"
          >
            {mode === 'overview' ? (
              <UsersIcon className="size-3.5" />
            ) : (
              <AudioLinesIcon className="size-3.5" />
            )}
            <span>
              {activeCue
                ? `${activeIndex + 1}/${cues.length} · ${formatDurationShort(totalDurationMs)}`
                : 'Voice & VTT'}
            </span>
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-80 space-y-2.5 p-3 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-medium text-foreground">Voice Persona</span>
            <Select
              value={voiceStyle}
              onValueChange={(value) => {
                if (!value) return;
                setVoiceStyle(value as DocAudioVoiceStyle);
              }}
            >
              <SelectTrigger
                aria-label="Voice persona"
                className="h-7 gap-1 px-2 text-xs capitalize data-[size=sm]:h-7"
                size="sm"
              >
                <SelectValue>{voiceStyle}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {DOC_AUDIO_VOICE_STYLES.map((style) => (
                  <SelectItem
                    className="text-xs capitalize"
                    key={style}
                    value={style}
                  >
                    {style}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {cloudSafePrivate ? (
            <div className="flex items-center gap-1.5 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 text-[11px] text-emerald-700 dark:text-emerald-300">
              <ShieldCheckIcon className="size-3.5 shrink-0" />
              <span>CloudSafe local-only speech enforced</span>
            </div>
          ) : null}

          {cues.length > 0 ? (
            <div className="max-h-52 space-y-1 overflow-y-auto pr-1">
              {cues.map((cue, idx) => (
                <button
                  key={cue.cueId}
                  className={cn(
                    'flex w-full cursor-pointer flex-col gap-0.5 rounded-md border px-2 py-1.5 text-left transition-colors',
                    idx === activeIndex
                      ? 'border-amber-500/60 bg-amber-50/80 text-foreground dark:bg-amber-950/40'
                      : 'border-transparent hover:bg-muted/60'
                  )}
                  type="button"
                  onClick={() => {
                    cleanupPlayback();
                    playCueAtIndex(cues, idx, speed, runIdRef.current);
                  }}
                >
                  <div className="flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
                    <span className="font-medium">
                      {cue.speakerName ? `${cue.speakerName} · ` : ''}
                      {cue.blockId}
                    </span>
                    <span className="font-mono">
                      {formatDurationShort(cue.startMs)}
                    </span>
                  </div>
                  <span className="line-clamp-2 text-[11px] text-foreground">
                    {cue.text}
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <p className="text-[11px] text-muted-foreground">
              Press Listen to generate block-synced WebVTT cues.
            </p>
          )}

          {lastVtt ? (
            <details className="rounded border border-border bg-muted/30 p-1.5">
              <summary className="cursor-pointer font-mono text-[10px] text-muted-foreground">
                WebVTT ({cues.length} cues)
              </summary>
              <pre className="mt-1 max-h-28 overflow-auto font-mono text-[10px] whitespace-pre-wrap text-muted-foreground">
                {lastVtt}
              </pre>
            </details>
          ) : null}
        </PopoverContent>
      </Popover>

      {errorMessage ? (
        <span
          className="text-[11px] font-medium text-destructive"
          data-slot="doc-audio-error"
          role="alert"
        >
          {errorMessage}
        </span>
      ) : null}
    </div>
  );
}

export interface VoiceTypingBarProps {
  readonly className?: string;
  readonly lang?: string;
  readonly onTranscriptApplied?: (info: {
    readonly applied: number;
    readonly transcript: string;
  }) => void;
}

const VOICE_QUICK_PHRASES = [
  'apply heading 2',
  'Quarterly summary period new paragraph',
  'bulleted list',
  'delete last word',
] as const;

/**
 * Continuous Voice Typing bar backed by Plite's `openSpeculativeLane` so interim
 * dictation hypotheses paint inline with zero undo or sync churn, then commit once
 * on finalization with lock and AuthoredPlugin guards.
 */
export function VoiceTypingBar({
  className,
  lang = 'en-US',
  onTranscriptApplied,
}: VoiceTypingBarProps) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();

  const [listening, setListening] = React.useState(false);
  const [interimText, setInterimText] = React.useState('');
  const [simulatedPhrase, setSimulatedPhrase] = React.useState('');
  const [statusMessage, setStatusMessage] = React.useState<string | null>(null);

  const recognitionRef = React.useRef<SpeechRecognitionLike | null>(null);
  const recognitionAbortRef = React.useRef<AbortController | null>(null);
  const laneRef = React.useRef<SpeculativeLane | null>(null);
  const laneRootRef = React.useRef<string | null>(null);
  const laneCounterRef = React.useRef<number>(0);

  const discardLane = React.useCallback(() => {
    if (laneRef.current) {
      try {
        laneRef.current.abort();
      } catch {
        // Ignore already-closed lane
      }
      laneRef.current = null;
      laneRootRef.current = null;
    }
    setInterimText('');
  }, []);

  const updateInterimLane = React.useCallback(
    (text: string) => {
      const trimmed = text.trim();
      setInterimText(trimmed);
      if (!trimmed) {
        discardLane();
        return;
      }

      const guard = canDictateAtSelection(editor);
      if (!guard.ok) {
        discardLane();
        setStatusMessage(guard.reason);
        return;
      }

      const selection = editor.read.selection();
      if (!selection) {
        discardLane();
        return;
      }

      const currentRoot = editor.read.view.root() ?? 'main';
      if (laneRef.current && laneRootRef.current !== currentRoot) {
        discardLane();
      }

      if (!laneRef.current) {
        laneCounterRef.current += 1;
        try {
          laneRef.current = openSpeculativeLane(editor, {
            anchor: {
              association: 'forward',
              at: selection.focus,
              deletion: 'drop',
              kind: 'point',
              root: currentRoot,
              side: 1,
            },
            deferDuringComposition: true,
            hypothesisTail: ` ${trimmed}`,
            id: `${DOC_AUDIO_SPECULATIVE_LANE_PREFIX}${laneCounterRef.current}`,
            onConflict: 'abort',
          });
          laneRootRef.current = currentRoot;
        } catch {
          laneRef.current = null;
        }
      } else {
        try {
          laneRef.current.revise({ hypothesisTail: ` ${trimmed}` });
        } catch {
          discardLane();
        }
      }
    },
    [discardLane, editor]
  );

  const commitFinalTranscript = React.useCallback(
    (transcript: string) => {
      discardLane();
      const actions = parseVoiceDictationInput(transcript);
      if (actions.length === 0) return;
      const result = applyVoiceDictationActions(editor, actions);
      if (result.error) {
        setStatusMessage(result.error);
        return;
      }
      if (result.control === 'stop' || result.control === 'pause') {
        recognitionRef.current?.stop();
        setListening(false);
        setStatusMessage('Dictation paused.');
      } else {
        setStatusMessage(null);
      }
      onTranscriptApplied?.({ applied: result.applied, transcript });
    },
    [discardLane, editor, onTranscriptApplied]
  );

  const stopListening = React.useCallback(() => {
    recognitionRef.current?.stop();
    recognitionRef.current = null;
    discardLane();
    setListening(false);
  }, [discardLane]);

  const toggleListening = React.useCallback(() => {
    if (readOnly) {
      setStatusMessage('Editor is read-only.');
      return;
    }
    if (listening) {
      stopListening();
      return;
    }

    const guard = canDictateAtSelection(editor);
    if (!guard.ok) {
      setStatusMessage(guard.reason);
      return;
    }

    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setStatusMessage(
        'Browser SpeechRecognition is unavailable here. Use Dictate Command below.'
      );
      return;
    }

    setStatusMessage(null);
    const recognition = new Ctor();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = lang;
    recognition.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        const piece = res?.[0]?.transcript ?? '';
        if (!piece) continue;
        if (res?.isFinal) {
          commitFinalTranscript(piece);
        } else {
          interim += piece;
        }
      }
      if (interim) {
        updateInterimLane(interim);
      }
    };
    recognitionAbortRef.current?.abort();
    const recController = new AbortController();
    recognitionAbortRef.current = recController;
    const onRecognitionError = (rawEvent: unknown) => {
      const errName =
        typeof rawEvent === 'object' &&
        rawEvent !== null &&
        'error' in rawEvent &&
        typeof (rawEvent as { error?: unknown }).error === 'string'
          ? (rawEvent as { error: string }).error
          : '';
      setStatusMessage(
        errName ? `Voice input error: ${errName}` : 'Voice input error.'
      );
      stopListening();
    };
    recognition.addEventListener?.('error', onRecognitionError, {
      once: true,
      signal: recController.signal,
    });
    recognition.onend = () => {
      discardLane();
      setListening(false);
    };
    recognitionRef.current = recognition;
    setListening(true);
    recognition.start();
  }, [
    commitFinalTranscript,
    discardLane,
    editor,
    lang,
    listening,
    readOnly,
    stopListening,
    updateInterimLane,
  ]);

  React.useEffect(
    () => () => {
      recognitionRef.current?.stop();
      discardLane();
    },
    [discardLane]
  );

  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-1.5 rounded-lg border border-border bg-background/95 px-2.5 py-1.5 text-xs shadow-2xs',
        className
      )}
      data-listening={listening ? 'true' : 'false'}
      data-slot="voice-typing-bar"
    >
      <Button
        aria-label={listening ? 'Stop voice typing' : 'Start voice typing'}
        className="h-7 gap-1.5 px-2.5 text-xs"
        data-slot="voice-typing-toggle"
        disabled={readOnly}
        size="sm"
        variant={listening ? 'destructive' : 'outline'}
        onClick={toggleListening}
      >
        {listening ? (
          <SquareIcon className="size-3.5" />
        ) : (
          <MicIcon className="size-3.5" />
        )}
        <span>{listening ? 'Stop Mic' : 'Voice Typing'}</span>
      </Button>

      <Popover>
        <PopoverTrigger asChild>
          <Button
            className="h-7 px-2 text-[11px]"
            data-slot="voice-command-popover-trigger"
            disabled={readOnly}
            size="sm"
            variant="ghost"
          >
            Dictate Command
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-80 space-y-2 p-3 text-xs">
          <div className="font-medium text-foreground">
            Spoken dictation & formatting
          </div>
          <form
            className="flex gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              if (!simulatedPhrase.trim()) return;
              commitFinalTranscript(simulatedPhrase);
              setSimulatedPhrase('');
            }}
          >
            <input
              aria-label="Dictation phrase or voice command"
              className="h-7 flex-1 rounded-md border border-border bg-background px-2 text-xs text-foreground"
              data-slot="voice-command-input"
              placeholder='e.g. "Shipped on time period new paragraph"'
              value={simulatedPhrase}
              onChange={(e) => {
                const next = e.target.value;
                setSimulatedPhrase(next);
                updateInterimLane(next);
              }}
            />
            <Button
              className="h-7 px-2.5 text-xs"
              data-slot="voice-command-submit"
              size="sm"
              type="submit"
            >
              Speak
            </Button>
          </form>
          <div className="flex flex-wrap gap-1">
            {VOICE_QUICK_PHRASES.map((phrase) => (
              <button
                key={phrase}
                className="cursor-pointer rounded border border-border bg-muted/50 px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
                type="button"
                onClick={() => commitFinalTranscript(phrase)}
              >
                {phrase}
              </button>
            ))}
          </div>
        </PopoverContent>
      </Popover>

      {interimText ? (
        <span
          className="max-w-44 truncate text-[11px] text-muted-foreground italic"
          data-slot="voice-typing-interim"
        >
          “{interimText}”
        </span>
      ) : null}

      {statusMessage ? (
        <span
          className="text-[11px] text-muted-foreground"
          data-slot="voice-typing-status"
          role="status"
        >
          {statusMessage}
        </span>
      ) : null}
    </div>
  );
}

const dictationDecorationSource = createSpeculativeDecorationSource<
  React.ReactNode,
  string
>({
  filter: (snapshot): snapshot is SpeculativeLaneSnapshot<string, undefined> =>
    snapshot.id.startsWith(DOC_AUDIO_SPECULATIVE_LANE_PREFIX) &&
    typeof snapshot.hypothesisTail === 'string',
  id: 'doc-audio-dictation',
  render: (snapshot) => (
    <span className="text-muted-foreground italic">
      {snapshot.hypothesisTail}
    </span>
  ),
});

export const DocAudioDictationPlugin = definePlugin('docAudioDictation', {
  decorate: {
    observe: dictationDecorationSource.observe,
    read: dictationDecorationSource.read,
    static: false,
  },
});

export const AudioButtonKit = [
  AudioButtonPlugin.configure({ component: AudioButtonElement }),
];

export const DocAudioKit = [
  ...AudioButtonKit,
  DocAudioPlugin,
  DocAudioDictationPlugin,
];
