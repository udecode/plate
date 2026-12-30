'use client';

import { cn } from 'cn';
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  MicIcon,
  PauseIcon,
  PlayIcon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
  SquareIcon,
  UsersIcon,
} from 'lucide-react';
import {
  type Block,
  decorationFacet,
  definePlugin,
  deleteRange,
  type DocumentJSON,
  elementOf,
  ends,
  getPluginStore,
  hasPlugin,
  insertText,
  marksAt,
  openSpeculativeLane,
  PLUGINS,
  point,
  provide,
  rangeOf,
  select,
  selectionOf,
  setMark,
  setProps,
  span,
  type SpeculativeLane,
  speculativeLanes,
  split,
  textOf,
  type Transaction,
  valueOf,
} from 'platejs';
import { AuthoredPlugin, authoredView } from 'platejs/authored';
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
} from 'platejs/labs/doc-audio';
import { LockPlugin, isLocked } from 'platejs/lock';
import {
  type Editor,
  EditorElement,
  type EditorElementProps,
  nodeView,
  useEditor,
  useEditorReadOnly,
  usePluginStore,
  type WidgetProps,
  widgetView,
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
  docAudioClearActiveCue,
  docAudioRequestPlayback,
  docAudioSetActiveCue,
  extractAcceptedDocSpeechBlocks,
} from './doc-audio-plugin';

export {
  docAudioClearActiveCue,
  docAudioRequestPlayback,
  docAudioSetActiveCue,
} from './doc-audio-plugin';

export const AudioButtonPlugin = BaseAudioButtonPlugin;
export const DocAudioPlugin = BaseDocAudioPlugin;

const SPEED_PRESETS = [0.75, 1, 1.25, 1.5, 2] as const;

const blocksOf = (reader: Editor | Transaction, root?: string): Block[] => {
  const { doc } = reader.state;
  const size = doc.size(root);
  if (size <= 0) return [];
  const out: Block[] = [];
  for (const [key, at] of doc.nodes(span(0, size, root))) {
    if (doc.resolve(at).length === 0) {
      const blk = elementOf(reader, key);
      if (blk) out.push(blk);
    }
  }
  return out;
};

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

const audioRequestKey = (request: {
  readonly label: string;
  readonly mode: DocAudioMode;
  readonly targetTabId?: string;
}) => `${request.mode}\u0000${request.targetTabId ?? ''}\u0000${request.label}`;

const playbackScopeKey = (
  tabId: string | null | undefined,
  resetKey: string | undefined
) => `${tabId ?? ''}\u0000${resetKey ?? ''}`;

const NO_CUES: readonly DocAudioVttCue[] = [];

const canDictateAtSelection = (
  editor: Editor
): { ok: true } | { ok: false; reason: string } => {
  const selRange = rangeOf(selectionOf(editor));
  if (!selRange) {
    return {
      ok: false,
      reason: 'Place your cursor inside the document before dictating.',
    };
  }
  if (
    hasPlugin(editor, AuthoredPlugin) &&
    (authoredView(editor).mode === 'accepted' ||
      authoredView(editor).mode === 'original')
  ) {
    return {
      ok: false,
      reason: 'Dictation is disabled in Authored preview mode.',
    };
  }
  if (hasPlugin(editor, LockPlugin) && isLocked(editor, selRange)) {
    return { ok: false, reason: 'Selected block is locked.' };
  }
  return { ok: true };
};

/** Places the caret at the end of the document when the view has no selection. */
export function ensureDictationSelection(editor: Editor) {
  if (selectionOf(editor)) return;
  const topBlocks = blocksOf(editor);
  const lastBlock = topBlocks.at(-1);
  if (!lastBlock || editor.readOnly) return;
  editor.update((tx) => {
    select(tx, point(lastBlock.end, lastBlock.root));
  });
}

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
  ensureDictationSelection(editor);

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
      const selRange = rangeOf(selectionOf(editor));
      let prefix = '';
      if (selRange) {
        const { focus } = selRange;
        const blk = blocksOf(editor, focus.root).find(
          (b) => focus.pos >= b.start && focus.pos <= b.end
        );
        if (blk && focus.pos > blk.start) {
          const prevChar = textOf(
            editor,
            span(focus.pos - 1, focus.pos, focus.root)
          );
          if (prevChar && !/\s/.test(prevChar)) {
            prefix = ' ';
          }
        }
      }
      editor.update((tx) => {
        insertText(tx, `${prefix}${action.text}`);
      });
      applied += 1;
      continue;
    }

    if (action.kind === 'punctuation') {
      editor.update((tx) => {
        insertText(tx, action.text);
      });
      applied += 1;
      continue;
    }

    if (action.kind === 'new-paragraph') {
      editor.update((tx) => {
        split(tx);
      });
      applied += 1;
      continue;
    }

    if (action.kind === 'new-line') {
      editor.update((tx) => {
        insertText(tx, '\n');
      });
      applied += 1;
      continue;
    }

    if (action.kind === 'delete-last-word') {
      const selRange = rangeOf(selectionOf(editor));
      if (selRange) {
        const { focus } = selRange;
        const blk = blocksOf(editor, focus.root).find(
          (b) => focus.pos >= b.start && focus.pos <= b.end
        );
        if (blk && focus.pos > blk.start) {
          const before = textOf(editor, span(blk.start, focus.pos, focus.root));
          const match = /(\s*\S+)\s*$/.exec(before);
          const charsToDelete = match ? match[0].length : 0;
          if (charsToDelete > 0) {
            editor.update((tx) => {
              deleteRange(
                tx,
                span(focus.pos - charsToDelete, focus.pos, focus.root)
              );
            });
            applied += 1;
          }
        }
      }
      continue;
    }

    if (action.kind === 'toggle-mark') {
      const markKey = action.mark;
      const selRange = rangeOf(selectionOf(editor));
      const currentMarks = selRange
        ? marksAt(editor.state, selRange.focus)
        : {};
      const active = Boolean(
        (currentMarks as Record<string, unknown>)[markKey]
      );
      editor.update((tx) => {
        setMark(tx, markKey, active ? null : true);
      });
      applied += 1;
      continue;
    }

    if (action.kind === 'set-block') {
      const selRange = rangeOf(selectionOf(editor));
      if (!selRange) continue;
      const { focus } = selRange;
      const topBlk = blocksOf(editor, focus.root).find(
        (b) => focus.pos >= b.at && focus.pos <= b.end + 1
      );
      if (!topBlk) continue;
      if (action.blockType === 'p') {
        editor.update((tx) => {
          setProps(tx, topBlk.key, {
            indent: null,
            listType: null,
            type: PLUGINS.paragraph,
          });
        });
      } else if (
        action.blockType === 'h1' ||
        action.blockType === 'h2' ||
        action.blockType === 'h3'
      ) {
        const level = Number(action.blockType[1]);
        editor.update((tx) => {
          setProps(tx, topBlk.key, { level, type: PLUGINS.heading });
        });
      } else if (action.blockType === 'ul' || action.blockType === 'ol') {
        editor.update((tx) => {
          setProps(tx, topBlk.key, {
            indent: 1,
            listType: action.blockType === 'ul' ? 'bulleted' : 'numbered',
            type: PLUGINS.paragraph,
          });
        });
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
export function AudioButtonElement(props: EditorElementProps) {
  const editor = useEditor();
  const playbackStatus = usePluginStore(DocAudioPlugin, 'status');
  const requestPlay = usePluginStore(DocAudioPlugin, 'requestPlay');
  const sanitized = sanitizeAudioButtonProps(props.element);
  const isPlayingThis =
    playbackStatus === 'playing' &&
    requestPlay !== null &&
    audioRequestKey(requestPlay) === audioRequestKey(sanitized);

  const displayLabel = isPlayingThis
    ? sanitized.label.replace(/^play\s+/iu, '')
    : sanitized.label;

  return (
    <EditorElement
      {...props}
      as="span"
      className="group/selected mx-0.5 inline-flex align-baseline"
      data-slot="audio-button"
    >
      <button
        aria-label={
          isPlayingThis ? `Pause ${displayLabel}` : `Play ${displayLabel}`
        }
        className={cn(
          'relative inline-flex cursor-pointer select-none items-center gap-1.5 overflow-hidden whitespace-nowrap rounded-full border border-border bg-background py-1 ps-1 pe-3 text-xs leading-5 font-medium text-foreground shadow-2xs outline-none sm:text-[13px]',
          'transition-[transform,background-color,border-color] duration-160 ease-[cubic-bezier(0.23,1,0.32,1)] hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.97] motion-reduce:transition-none motion-reduce:active:scale-100',
          'group-data-[editor-selected=true]/selected:ring-2 group-data-[editor-selected=true]/selected:ring-ring group-data-[editor-selected=true]/selected:ring-offset-1',
          isPlayingThis &&
            'border-amber-500/50 bg-amber-50 hover:bg-amber-100/70 after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-amber-500/80 dark:bg-amber-950/40 dark:hover:bg-amber-950/60'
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
          docAudioRequestPlayback(editor, sanitized);
        }}
      >
        <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
          {isPlayingThis ? (
            <PauseIcon className="size-2.5 fill-current" />
          ) : (
            <PlayIcon className="size-2.5 translate-x-px fill-current" />
          )}
        </span>
        <span>{displayLabel}</span>
        {sanitized.mode === 'overview' ? (
          <UsersIcon
            aria-hidden="true"
            className="size-3.5 text-muted-foreground"
          />
        ) : null}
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
  readonly documentSnapshot?: DocumentJSON;
  /** Optional Pro Worker synthesis hook returning an authenticated manifest. */
  readonly onSynthesize?: (params: {
    readonly mode: DocAudioMode;
    readonly speed: number;
    readonly tabId: string | null;
    readonly voiceStyle: DocAudioVoiceStyle;
  }) => Promise<DocAudioSynthesizeResult>;
  /** Optional callback to switch active tab when an AudioButton targets another tab. */
  readonly onSelectTab?: (tabId: string) => void;
  /**
   * Stops playback when it changes, like a `targetTabId` change the player did
   * not start. Pass the audience or document version the cues were built from.
   */
  readonly resetKey?: string;
  readonly tabs?: readonly DocAudioPlayerTabOption[];
  readonly targetTabId?: string | null;
}

const AUDIO_MODE_OPTIONS = [
  ['read-aloud', 'Read aloud'],
  ['summary', 'Summary'],
  ['overview', '2-Speaker'],
] as const;

/**
 * Tab-aware Document Audio Player (`Listen to this tab`, `Summary`, and
 * `2-Speaker Overview`) with real utterance/VTT paragraph-synced highlighting
 * and CloudSafe `localService` browser voice enforcement. Renders as a slim,
 * borderless toolbar group; mode, speed, voice and cues live in its popover.
 */
export function DocAudioPlayer({
  className,
  cloudSafePrivate = false,
  documentSnapshot,
  onSelectTab,
  onSynthesize,
  resetKey,
  tabs,
  targetTabId,
}: DocAudioPlayerProps) {
  const editor = useEditor();
  const requestPlay = usePluginStore(DocAudioPlugin, 'requestPlay');
  const requestToken = usePluginStore(DocAudioPlugin, 'requestToken');
  const status = usePluginStore(DocAudioPlugin, 'status');
  const activeIndex = usePluginStore(DocAudioPlugin, 'activeCueIndex');
  const playbackScope = playbackScopeKey(targetTabId, resetKey);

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
  // Cues and errors belong to the tab and audience they were built for, so a
  // scope change hides them without a reset effect.
  const [cueRun, setCueRun] = React.useState<{
    readonly cues: readonly DocAudioVttCue[];
    readonly scope: string;
    readonly vtt: string;
  }>({ cues: NO_CUES, scope: playbackScope, vtt: '' });
  const cues = cueRun.scope === playbackScope ? cueRun.cues : NO_CUES;
  const lastVtt = cueRun.scope === playbackScope ? cueRun.vtt : '';
  const [playbackError, setPlaybackError] = React.useState<{
    readonly message: string;
    readonly scope: string;
  } | null>(null);
  const errorMessage =
    playbackError?.scope === playbackScope ? playbackError.message : null;
  const [panelOpen, setPanelOpen] = React.useState(false);

  const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const audioRef = React.useRef<HTMLAudioElement | null>(null);
  const utteranceRef = React.useRef<SpeechSynthesisUtterance | null>(null);
  const listenerAbortRef = React.useRef<AbortController | null>(null);
  const blobUrlsRef = React.useRef<string[]>([]);
  const lastRequestTokenRef = React.useRef<number>(requestToken);
  const runIdRef = React.useRef<number>(0);
  const playbackScopeRef = React.useRef<string>(playbackScope);
  const activeRequestKeyRef = React.useRef<string | null>(null);

  const reportError = React.useCallback((message: string) => {
    setPlaybackError({ message, scope: playbackScopeRef.current });
    setPanelOpen(true);
  }, []);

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
      docAudioClearActiveCue(editor);
    },
    [cleanupPlayback, editor]
  );

  const buildLocalCues = React.useCallback(
    (
      nextMode: DocAudioMode,
      nextTabId: string | null,
      nextSpeed: number
    ): readonly DocAudioVttCue[] => {
      const sel = rangeOf(selectionOf(editor));
      const mountedRoot = (sel ? ends(sel).root : undefined) ?? 'main';
      const snapshot: DocumentJSON = documentSnapshot ?? valueOf(editor);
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
        },
        documentSnapshot ? undefined : editor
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
      if (!cue || nextStatus === 'idle') {
        docAudioClearActiveCue(editor);
        return;
      }
      docAudioSetActiveCue(editor, {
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
          reportError(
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
        reportError(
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
    [cloudSafePrivate, highlightCue, reportError]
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
      setPlaybackError(null);

      const nextMode = overrides?.mode ?? mode;
      const nextSpeed = clampDocAudioSpeed(overrides?.speed ?? speed);
      const nextVoice = overrides?.voiceStyle ?? voiceStyle;
      const nextTabId =
        overrides?.tabId !== undefined ? overrides.tabId : selectedTabId;
      const startIndex = overrides?.startIndex ?? 0;

      if (nextMode !== mode) setMode(nextMode);
      if (nextSpeed !== speed) setSpeed(nextSpeed);
      if (nextVoice !== voiceStyle) setVoiceStyle(nextVoice);
      const switchesTab = nextTabId !== selectedTabId;
      const runScope =
        switchesTab && nextTabId && onSelectTab
          ? playbackScopeKey(nextTabId, resetKey)
          : playbackScope;
      // Claim the scope first so the tab switch this run causes does not stop it.
      playbackScopeRef.current = runScope;
      if (switchesTab) {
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
          setCueRun({ cues: parsedCues, scope: runScope, vtt: vttText });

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
          reportError(
            error instanceof Error ? error.message : 'Audio synthesis failed.'
          );
          highlightCue(null, -1, 'idle');
          return;
        }
      }

      const localCues = buildLocalCues(nextMode, nextTabId, nextSpeed);
      if (localCues.length === 0) {
        reportError('No readable text in the selected tab.');
        highlightCue(null, -1, 'idle');
        return;
      }
      setCueRun({
        cues: localCues,
        scope: runScope,
        vtt: buildDocAudioVtt(localCues),
      });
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
      playbackScope,
      reportError,
      resetKey,
      selectedTabId,
      setSelectedTabId,
      speed,
      voiceStyle,
    ]
  );

  // A tab or audience change this player did not start leaves the cues
  // pointing at blocks that no longer exist, so playback stops.
  React.useEffect(() => {
    if (playbackScopeRef.current === playbackScope) return;
    playbackScopeRef.current = playbackScope;
    cleanupPlayback();
    docAudioClearActiveCue(editor);
  }, [cleanupPlayback, editor, playbackScope]);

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

  // Playback started outside an inline button no longer belongs to it.
  const detachInlineRequest = React.useCallback(() => {
    activeRequestKeyRef.current = null;
    getPluginStore(editor, BaseDocAudioPlugin).set({ requestPlay: null });
  }, [editor]);

  // Respond to inline <AudioButtonElement> clicks via BaseDocAudioPlugin viewStore.
  // A second click on the button that owns the current run pauses or resumes it.
  React.useEffect(() => {
    if (requestToken === lastRequestTokenRef.current || !requestPlay) {
      return;
    }
    lastRequestTokenRef.current = requestToken;
    const key = audioRequestKey(requestPlay);
    if (status !== 'idle' && activeRequestKeyRef.current === key) {
      togglePlayPause();
      return;
    }
    activeRequestKeyRef.current = key;
    void startPlayback({
      mode: requestPlay.mode,
      speed: requestPlay.speed ?? 1,
      startIndex: 0,
      tabId: requestPlay.targetTabId ?? null,
      voiceStyle: requestPlay.voiceStyle ?? 'narrator',
    });
  }, [requestPlay, requestToken, startPlayback, status, togglePlayPause]);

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
  const isActive = status !== 'idle';

  return (
    <div
      className={cn('flex shrink-0 items-center gap-0.5', className)}
      data-mode={mode}
      data-slot="doc-audio-player"
      data-status={status}
    >
      <Button
        aria-label={status === 'playing' ? 'Pause audio' : 'Listen to this tab'}
        className={cn(
          'h-8 gap-1.5 px-2.5 text-[13px] sm:min-w-[82px]',
          isActive && 'max-sm:w-8 max-sm:px-0'
        )}
        data-slot="doc-audio-play"
        size="sm"
        variant={isActive ? 'secondary' : 'outline'}
        onClick={() => {
          if (!isActive) detachInlineRequest();
          togglePlayPause();
        }}
      >
        {status === 'playing' ? (
          <PauseIcon className="size-3.5 fill-current" />
        ) : (
          <PlayIcon className="size-3.5 fill-current" />
        )}
        <span className={cn(isActive && 'max-sm:sr-only')}>
          {status === 'playing'
            ? 'Pause'
            : status === 'paused'
              ? 'Resume'
              : 'Listen'}
        </span>
      </Button>

      {isActive ? (
        <>
          <Button
            aria-label="Previous cue"
            disabled={activeIndex <= 0}
            size="icon-sm"
            variant="ghost"
            onClick={() => stepCue(-1)}
          >
            <ChevronLeftIcon className="size-4" />
          </Button>
          <Button
            aria-label="Next cue"
            disabled={activeIndex >= cues.length - 1}
            size="icon-sm"
            variant="ghost"
            onClick={() => stepCue(1)}
          >
            <ChevronRightIcon className="size-4" />
          </Button>
          <Button
            aria-label="Stop audio"
            size="icon-sm"
            variant="ghost"
            onClick={stopPlayback}
          >
            <SquareIcon className="size-3 fill-current" />
          </Button>
        </>
      ) : null}

      <Popover
        open={panelOpen}
        onOpenChange={(nextOpen) => setPanelOpen(nextOpen)}
      >
        <PopoverTrigger asChild>
          <Button
            aria-label="Audio options"
            className={cn(
              'relative h-8 gap-1 text-xs',
              isActive && cues.length > 0 ? 'px-2' : 'w-8 px-0'
            )}
            data-slot="doc-audio-cues-trigger"
            size="sm"
            variant="ghost"
          >
            {isActive && cues.length > 0 ? (
              <span className="font-mono tabular-nums">
                {activeIndex + 1}/{cues.length} ·{' '}
                {formatDurationShort(totalDurationMs)}
              </span>
            ) : (
              <SlidersHorizontalIcon className="size-4" />
            )}
            {errorMessage ? (
              <span
                aria-hidden="true"
                className="absolute top-1 right-1 size-1.5 rounded-full bg-destructive"
              />
            ) : null}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-80 space-y-3 p-3 text-xs">
          {errorMessage ? (
            <p
              className="rounded-md border border-destructive/30 bg-destructive/5 px-2.5 py-2 text-destructive"
              data-slot="doc-audio-error"
              role="alert"
            >
              {errorMessage}
            </p>
          ) : null}

          <div className="space-y-1.5">
            <span className="font-medium text-muted-foreground">Mode</span>
            <div
              aria-label="Audio mode"
              className="grid grid-cols-3 rounded-md bg-muted p-0.5"
              role="group"
            >
              {AUDIO_MODE_OPTIONS.map(([m, label]) => (
                <button
                  key={m}
                  aria-pressed={mode === m}
                  className={cn(
                    'cursor-pointer rounded-sm px-2 py-1 font-medium transition-colors',
                    mode === m
                      ? 'bg-background text-foreground shadow-xs'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                  data-slot={`doc-audio-mode-${m}`}
                  type="button"
                  onClick={() => {
                    setMode(m);
                    if (status === 'playing') {
                      detachInlineRequest();
                      void startPlayback({ mode: m, startIndex: 0 });
                    }
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1.5">
              <span className="font-medium text-muted-foreground">Speed</span>
              <Select
                value={String(speed)}
                onValueChange={(value) => {
                  if (!value) return;
                  setSpeed(clampDocAudioSpeed(Number(value)));
                }}
              >
                <SelectTrigger
                  aria-label="Playback speed"
                  className="h-8 w-full font-mono text-xs data-[size=sm]:h-8"
                  size="sm"
                >
                  <SelectValue>{speed}x</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {SPEED_PRESETS.map((s) => (
                    <SelectItem
                      className="font-mono text-xs"
                      key={s}
                      value={String(s)}
                    >
                      {s}x
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <span className="font-medium text-muted-foreground">Voice</span>
              <Select
                value={voiceStyle}
                onValueChange={(value) => {
                  if (!value) return;
                  setVoiceStyle(value as DocAudioVoiceStyle);
                }}
              >
                <SelectTrigger
                  aria-label="Voice persona"
                  className="h-8 w-full text-xs capitalize data-[size=sm]:h-8"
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
          </div>

          {tabs && tabs.length > 0 ? (
            <div className="space-y-1.5">
              <span className="font-medium text-muted-foreground">Tab</span>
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
                  className="h-8 w-full text-xs data-[size=sm]:h-8"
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
            </div>
          ) : null}

          {cloudSafePrivate ? (
            <div className="flex items-center gap-1.5 rounded-md border border-border bg-muted/50 px-2.5 py-1.5 text-muted-foreground">
              <ShieldCheckIcon className="size-3.5 shrink-0" />
              <span>CloudSafe: only local browser voices are used.</span>
            </div>
          ) : null}

          <div className="space-y-1.5">
            <span className="font-medium text-muted-foreground">Cues</span>
            {cues.length > 0 ? (
              <div className="max-h-48 space-y-0.5 overflow-y-auto pe-1">
                {cues.map((cue, idx) => (
                  <button
                    key={cue.cueId}
                    className={cn(
                      'flex w-full cursor-pointer flex-col gap-0.5 rounded-md border px-2 py-1.5 text-left transition-colors',
                      idx === activeIndex && isActive
                        ? 'border-amber-500/50 bg-amber-50 dark:bg-amber-950/40'
                        : 'border-transparent hover:bg-muted/60'
                    )}
                    type="button"
                    onClick={() => {
                      cleanupPlayback();
                      playCueAtIndex(cues, idx, speed, runIdRef.current);
                    }}
                  >
                    <span className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                      <span className="font-medium">
                        {cue.speakerName ?? `Cue ${idx + 1}`}
                      </span>
                      <span className="font-mono tabular-nums">
                        {formatDurationShort(cue.startMs)}
                      </span>
                    </span>
                    <span className="line-clamp-2 text-foreground">
                      {cue.text}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <p className="text-muted-foreground">
                Start playback to build cues synced to each paragraph.
              </p>
            )}
          </div>

          {lastVtt ? (
            <details className="rounded-md border border-border bg-muted/30 p-1.5">
              <summary className="cursor-pointer font-mono text-[11px] text-muted-foreground">
                WebVTT ({cues.length} cues)
              </summary>
              <pre className="mt-1 max-h-28 overflow-auto font-mono text-[11px] whitespace-pre-wrap text-muted-foreground">
                {lastVtt}
              </pre>
            </details>
          ) : null}
        </PopoverContent>
      </Popover>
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
 * Continuous Voice Typing control backed by Plate's `openSpeculativeLane` so
 * interim dictation hypotheses paint inline with zero undo or sync churn, then
 * commit once on finalization with lock and AuthoredPlugin guards. Status and
 * typed commands live in an anchored popover, so the toolbar never changes width.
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
  const [commandOpen, setCommandOpen] = React.useState(false);

  const recognitionRef = React.useRef<SpeechRecognitionLike | null>(null);
  const recognitionAbortRef = React.useRef<AbortController | null>(null);
  const laneRef = React.useRef<SpeculativeLane<string, object> | null>(null);
  const laneRootRef = React.useRef<string | null>(null);
  const laneCounterRef = React.useRef<number>(0);

  const showStatus = React.useCallback((message: string) => {
    setStatusMessage(message);
    setCommandOpen(true);
  }, []);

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

      ensureDictationSelection(editor);
      const guard = canDictateAtSelection(editor);
      if (!guard.ok) {
        discardLane();
        showStatus(guard.reason);
        return;
      }

      const selRange = rangeOf(selectionOf(editor));
      if (!selRange) {
        discardLane();
        return;
      }

      const currentRoot = ends(selRange).root ?? 'main';
      if (laneRef.current && laneRootRef.current !== currentRoot) {
        discardLane();
      }

      if (!laneRef.current) {
        laneCounterRef.current += 1;
        try {
          laneRef.current = openSpeculativeLane<string>(editor, {
            at: selRange.focus,
            id: `${DOC_AUDIO_SPECULATIVE_LANE_PREFIX}${laneCounterRef.current}`,
            onEdit: 'abort',
            tail: ` ${trimmed}`,
          });
          laneRootRef.current = currentRoot;
        } catch {
          laneRef.current = null;
        }
      } else {
        try {
          laneRef.current.revise({ tail: ` ${trimmed}` });
        } catch {
          discardLane();
        }
      }
    },
    [discardLane, editor, showStatus]
  );

  const commitFinalTranscript = React.useCallback(
    (transcript: string) => {
      discardLane();
      const actions = parseVoiceDictationInput(transcript);
      if (actions.length === 0) return;
      const result = applyVoiceDictationActions(editor, actions);
      if (result.error) {
        showStatus(result.error);
        return;
      }
      if (result.control === 'stop' || result.control === 'pause') {
        recognitionRef.current?.stop();
        setListening(false);
      }
      setStatusMessage(null);
      onTranscriptApplied?.({ applied: result.applied, transcript });
    },
    [discardLane, editor, onTranscriptApplied, showStatus]
  );

  const stopListening = React.useCallback(() => {
    recognitionRef.current?.stop();
    recognitionRef.current = null;
    discardLane();
    setListening(false);
  }, [discardLane]);

  const toggleListening = React.useCallback(() => {
    if (readOnly) {
      showStatus('Editor is read-only.');
      return;
    }
    if (listening) {
      stopListening();
      return;
    }

    ensureDictationSelection(editor);
    const guard = canDictateAtSelection(editor);
    if (!guard.ok) {
      showStatus(guard.reason);
      return;
    }

    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      showStatus(
        'Voice input is not available in this browser. Type a phrase or pick a command below.'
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
      showStatus(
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
    updateInterimLane('Listening…');
    recognition.start();
  }, [
    commitFinalTranscript,
    discardLane,
    editor,
    lang,
    listening,
    readOnly,
    showStatus,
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
      className={cn('flex shrink-0 items-center', className)}
      data-listening={listening ? 'true' : 'false'}
      data-slot="voice-typing-bar"
    >
      <Button
        aria-label={listening ? 'Stop voice typing' : 'Start voice typing'}
        aria-pressed={listening}
        className="h-8 justify-center gap-1.5 rounded-e-none px-2.5 text-[13px] max-sm:w-8 max-sm:px-0 sm:w-[100px]"
        data-slot="voice-typing-toggle"
        disabled={readOnly}
        size="sm"
        variant={listening ? 'secondary' : 'ghost'}
        onClick={toggleListening}
      >
        <span className="relative inline-flex size-4 shrink-0 items-center justify-center">
          <MicIcon className="size-4" />
          {listening ? (
            <span
              aria-hidden="true"
              className="absolute -top-0.5 -right-0.5 flex size-2"
            >
              <span className="absolute inset-0 rounded-full bg-red-500 motion-safe:animate-ping motion-safe:opacity-75" />
              <span className="relative size-2 rounded-full bg-red-500 ring-1 ring-background" />
            </span>
          ) : null}
        </span>
        <span className="max-sm:sr-only">
          {listening ? 'Listening' : 'Voice'}
        </span>
      </Button>

      <Popover
        open={commandOpen}
        onOpenChange={(nextOpen) => {
          setCommandOpen(nextOpen);
          if (!nextOpen) setStatusMessage(null);
        }}
      >
        <PopoverTrigger asChild>
          <Button
            aria-label="Dictation commands"
            className="h-8 w-6 rounded-s-none px-0"
            data-slot="voice-command-popover-trigger"
            disabled={readOnly}
            size="sm"
            variant={listening ? 'secondary' : 'ghost'}
          >
            <ChevronDownIcon className="size-3.5" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-80 space-y-2.5 p-3 text-xs">
          {statusMessage ? (
            <p
              className="rounded-md bg-muted px-2.5 py-2 text-muted-foreground"
              data-slot="voice-typing-status"
              role="status"
            >
              {statusMessage}
            </p>
          ) : null}
          <div className="font-medium text-foreground">
            Type what you would say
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
              className="h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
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
              className="h-8 px-3 text-xs"
              data-slot="voice-command-submit"
              size="sm"
              type="submit"
            >
              Speak
            </Button>
          </form>
          {interimText ? (
            <p
              className="truncate text-muted-foreground italic"
              data-slot="voice-typing-interim"
            >
              {interimText}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-1">
            {VOICE_QUICK_PHRASES.map((phrase) => (
              <button
                key={phrase}
                className="cursor-pointer rounded-md border border-border bg-muted/50 px-2 py-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                type="button"
                onClick={() => commitFinalTranscript(phrase)}
              >
                {phrase}
              </button>
            ))}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}

const DICTATION_WIDGET_NAME = 'doc-audio-dictation';

function DictationGhostWidget({ editor, widget }: WidgetProps) {
  const laneId = widget.slice(`${DICTATION_WIDGET_NAME}:`.length);
  const lane = speculativeLanes(editor).find((item) => item.id === laneId);
  if (!lane || typeof lane.tail !== 'string' || lane.tail.length === 0) {
    return null;
  }
  return <span className="text-muted-foreground italic">{lane.tail}</span>;
}

export const DocAudioDictationPlugin = definePlugin({
  key: 'docAudioDictation',
  build() {
    return [
      provide(decorationFacet, {
        decorate: ({ editor }) =>
          speculativeLanes(editor)
            .filter(
              (snapshot) =>
                snapshot.status === 'active' &&
                snapshot.id.startsWith(DOC_AUDIO_SPECULATIVE_LANE_PREFIX) &&
                typeof snapshot.tail === 'string' &&
                snapshot.tail.length > 0
            )
            .map((snapshot) => ({
              at: snapshot.at.focus,
              block: false,
              key: `${DICTATION_WIDGET_NAME}:${snapshot.id}`,
              kind: 'widget' as const,
            })),
        pluginKey: 'docAudioDictation',
      }),
      widgetView({
        component: DictationGhostWidget,
        name: DICTATION_WIDGET_NAME,
      }),
    ];
  },
});

export const AudioButtonKit = [
  AudioButtonPlugin,
  nodeView({
    component: AudioButtonElement,
    type: AudioButtonPlugin.key,
  }),
];

export const DocAudioKit = [
  ...AudioButtonKit,
  DocAudioPlugin,
  DocAudioDictationPlugin,
];
