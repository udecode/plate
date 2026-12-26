'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  TriangleAlertIcon,
  CornerDownLeftIcon,
  MicIcon,
  ScrollTextIcon,
  ShieldCheckIcon,
  SquareIcon,
} from 'lucide-react';
import {
  type Path,
  type Point,
  isElementNode,
  isTextNode,
  nodeText,
  nodesById,
  nodesGet,
  nodesInsert,
  nodesSet,
  pointsEnd,
  textDelete,
  textInsert,
  valueGet,
} from 'platejs';
import { authoredPropose } from 'platejs/authored';
import {
  type MeetingConsentMode,
  type MeetingSpeaker,
  type MeetingWikilinkTarget,
  type TranscriptSegment,
  buildMeetingAuthoredData,
  formatTimestampMs,
  planBoldAnchoredEnhancement,
  verifyBoldAnchorsPreserved,
} from 'platejs/labs/meeting-docs';
import {
  type EditorElementProps,
  EditorElement,
  useEditor,
  useEditorSelector,
  nodeView,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import {
  BaseMeetingCitationPlugin,
  MEETING_CITATION_TYPE,
  MEETING_CONSENT_LABEL,
  meetingCitationPillClassName,
  meetingSpeakerTone,
} from '@/registry/components/editor/meeting-notes-workspace-shell';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { SuggestionReviewBar } from '@/registry/components/editor/suggestion-review-bar';
import { inlineSuggestionVariants } from '@/registry/lib/inline-suggestion';
import {
  type VoiceTarget,
  findSpokenSpanInText,
  parseSpokenFeedback,
} from '@/registry/lib/spoken-feedback';

type MeetingCitationContextValue = Readonly<{
  activeSegmentId: string | null;
  selectSegment: (segmentId: string) => void;
}>;

const MeetingCitationContext =
  React.createContext<MeetingCitationContextValue | null>(null);

export const MeetingCitationPlugin = BaseMeetingCitationPlugin;

export function MeetingCitationElement(
  props: EditorElementProps<typeof MeetingCitationPlugin>
) {
  const { element } = props;
  const context = React.useContext(MeetingCitationContext);
  const active = context?.activeSegmentId === element.segmentId;

  return (
    <EditorElement
      {...props}
      as="span"
      className={cn('inline-block align-baseline', inlineSuggestionVariants())}
      attributes={{
        ...props.attributes,
        contentEditable: false,
        'data-editor-value': element.citationLabel,
        'data-slot': 'meeting-citation',
        'data-state': active ? 'active' : 'inactive',
      }}
    >
      <button
        aria-label={`Jump to ${element.speakerLabel} at ${formatTimestampMs(element.startMs)}`}
        className={cn(
          meetingCitationPillClassName,
          'cursor-pointer transition-colors hover:border-foreground/30 hover:text-foreground',
          active &&
            'border-amber-500/50 bg-amber-500/15 text-amber-800 dark:text-amber-200'
        )}
        onClick={() => context?.selectSegment(element.segmentId)}
        onMouseDown={(event) => event.preventDefault()}
        type="button"
      >
        <span className="font-mono tabular-nums">
          {formatTimestampMs(element.startMs)}
        </span>
        {element.speakerLabel}
      </button>
      {props.children}
    </EditorElement>
  );
}

export const MeetingCitationKit = [
  MeetingCitationPlugin,
  nodeView({
    component: MeetingCitationElement,
    hydrate: 'eager',
    type: MeetingCitationPlugin.key,
  }),
];

type SpeechResultEvent = Readonly<{
  results: ArrayLike<ArrayLike<{ transcript: string }>>;
}>;

type SpeechRecognitionLike = {
  addEventListener: {
    (
      type: 'error',
      listener: () => void,
      options: Readonly<{ signal: AbortSignal }>
    ): void;
    (
      type: 'result',
      listener: (event: SpeechResultEvent) => void,
      options: Readonly<{ signal: AbortSignal }>
    ): void;
  };
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start: () => void;
  stop: () => void;
};

const getSpeechRecognition = () => {
  if (typeof window === 'undefined') return undefined;
  const speechWindow = window as unknown as {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  };

  return speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
};

// Spoken commands search every unlocked block, so the parser only needs a
// block-shaped target to pick block clause rules.
const COMMAND_TARGET: VoiceTarget = {
  blockId: 'meeting-notes',
  kind: 'block',
  label: 'Meeting notes',
  preview: '',
};

type TextRun = Readonly<{ end: number; path: Path; start: number }>;

const collectRuns = (node: unknown, path: Path, runs: TextRun[] = []) => {
  if (isTextNode(node)) {
    const start = runs.at(-1)?.end ?? 0;
    runs.push({ end: start + node.text.length, path, start });
  } else if (isElementNode(node)) {
    node.children.forEach((child, index) => {
      collectRuns(child, [...path, index], runs);
    });
  }

  return runs;
};

const pointAt = (node: unknown, path: Path, offset: number): Point | null => {
  const runs = collectRuns(node, path);
  const run =
    runs.find((item) => offset >= item.start && offset < item.end) ??
    [...runs]
      .reverse()
      .find((item) => offset >= item.start && offset <= item.end);

  return run ? { offset: offset - run.start, path: run.path } : null;
};

const capitalize = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1);

export interface MeetingNotesWorkspaceProps {
  consentMode: MeetingConsentMode;
  meetingId: string;
  meetingTitle: string;
  segments: readonly TranscriptSegment[];
  speakers: readonly MeetingSpeaker[];
  /** Name shown on voice-command provenance; authorship stays `editor.userId`. */
  actorName?: string;
  className?: string;
  quickCommands?: readonly string[];
  subtitle?: string;
  wikilinkTargets?: readonly MeetingWikilinkTarget[];
  /** Gate run before any microphone capture starts. Return false to block it. */
  onAuthorizeCapture?: () => boolean | Promise<boolean>;
}

const EMPTY_COMMANDS: readonly string[] = [];

/**
 * Granola-style meeting notes over a Plate editor. Enhance expands the gaps
 * around bold shorthand into tracked proposals with transcript citations, and
 * spoken or typed commands land as tracked edits by the signed-in editor.
 * Render inside `EditorRoot` with `AuthoredPlugin` and `MeetingCitationKit`.
 */
export function MeetingNotesWorkspace({
  actorName = 'You',
  className,
  consentMode,
  meetingId,
  meetingTitle,
  onAuthorizeCapture,
  quickCommands = EMPTY_COMMANDS,
  segments,
  speakers,
  subtitle,
  wikilinkTargets,
}: MeetingNotesWorkspaceProps) {
  const editor = useEditor();
  const [baseline] = React.useState(() => valueGet(editor));
  const anchors = useEditorSelector(
    (current) => {
      const result = verifyBoldAnchorsPreserved(baseline, valueGet(current));

      return `${result.beforeAnchorCount - result.missingAnchors.length}/${result.missingAnchors.length}`;
    },
    { dependsOn: 'document' }
  );
  const [preserved, missing] = anchors.split('/').map(Number);

  const [activeSegmentId, setActiveSegmentId] = React.useState<string | null>(
    null
  );
  const [speakerFilter, setSpeakerFilter] = React.useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = React.useState(true);
  const [mobilePanel, setMobilePanel] = React.useState<'notes' | 'transcript'>(
    'notes'
  );
  const [command, setCommand] = React.useState('');
  const [listening, setListening] = React.useState(false);
  const [status, setStatus] = React.useState<string | null>(null);
  const recognitionRef = React.useRef<Readonly<{ stop: () => void }> | null>(
    null
  );
  const commandRef = React.useRef('');
  const commandSeqRef = React.useRef(0);
  const transcriptRef = React.useRef<HTMLOListElement>(null);

  const speakerName = (speakerId: string) =>
    speakers.find((speaker) => speaker.id === speakerId)?.name ?? speakerId;
  const visibleSegments = segments.filter(
    (segment) =>
      !segment.confidential &&
      (speakerFilter === null || segment.speakerId === speakerFilter)
  );

  const selectSegment = React.useCallback((segmentId: string) => {
    setActiveSegmentId(segmentId);
    setSpeakerFilter(null);
    setDrawerOpen(true);
    setMobilePanel('transcript');
    requestAnimationFrame(() => {
      transcriptRef.current
        ?.querySelector(`[data-segment-id="${CSS.escape(segmentId)}"]`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  }, []);

  const citationContext = React.useMemo(
    () => ({ activeSegmentId, selectSegment }),
    [activeSegmentId, selectSegment]
  );

  const enhance = () => {
    const plan = planBoldAnchoredEnhancement({
      document: valueGet(editor),
      meetingId,
      segments,
      speakers,
      wikilinkTargets,
    });
    let proposed = 0;

    // One update per block keeps one propose() and one provenance per card.
    for (const item of plan.enhancements) {
      editor.update((tx) => {
        const entry = nodesById(tx, item.blockId);
        if (!entry || !isElementNode(entry.node)) return;
        const cited = entry.node.children.some(
          (child) =>
            isElementNode(child) && child.type === MEETING_CITATION_TYPE
        );
        const end = pointsEnd(tx, entry.path);
        if (cited || !end) return;

        authoredPropose(tx, {
          data: buildMeetingAuthoredData(item.provenance),
        });
        nodesInsert(
          tx,
          [
            { text: ` — ${item.expandedDetail} ` },
            {
              ...item.citation,
              children: [{ text: '' }],
              type: MEETING_CITATION_TYPE,
            },
            ...(item.wikilink
              ? [
                  { text: ' See ' },
                  {
                    children: [{ text: '' }],
                    label: item.wikilink.label,
                    ref: item.wikilink.slug,
                    type: 'reference',
                  },
                ]
              : []),
            { text: '' },
          ],
          { at: end }
        );
        proposed += 1;
      });
    }

    const locked = plan.skippedLockedBlockIds.length;
    setStatus(
      proposed === 0
        ? 'Notes already cite the transcript'
        : `Proposed ${proposed} enhancement${proposed === 1 ? '' : 's'}${locked ? ` · ${locked} locked block skipped` : ''}`
    );
  };

  const runCommand = (raw: string) => {
    const transcript = raw.trim();
    if (!transcript) return;
    let applied = 0;

    for (const action of parseSpokenFeedback(transcript, COMMAND_TARGET)) {
      const blocks = valueGet(editor).children;
      commandSeqRef.current += 1;
      const data = buildMeetingAuthoredData({
        citationLabel: `Voice · ${actorName}`,
        meetingId,
        segmentId: `voice-${commandSeqRef.current}`,
        source: 'voice-command',
        speakerId: editor.userId ?? 'local',
        speakerLabel: actorName,
        timestampMs: 0,
      });

      if (action.kind === 'insert') {
        let index = -1;
        for (let i = blocks.length - 1; i >= 0; i -= 1) {
          if (blocks[i]?.locked !== true) {
            index = i;
            break;
          }
        }
        const previous = blocks[index];
        if (!previous) continue;
        editor.update((tx) => {
          authoredPropose(tx, { data });
          nodesInsert(
            tx,
            {
              children: [{ text: capitalize(action.text) }],
              indent: previous.indent,
              listType: previous.listType,
              type: previous.type,
            },
            { at: [index + 1] }
          );
        });
        applied += 1;
        continue;
      }
      if (
        action.kind !== 'replace' &&
        action.kind !== 'delete' &&
        action.kind !== 'format'
      ) {
        continue;
      }

      const index = blocks.findIndex(
        (block) =>
          block.locked !== true &&
          findSpokenSpanInText(nodeText(block), action.find) !== null
      );
      const block = blocks[index];
      const blockText = block ? nodeText(block) : '';
      const span = block && findSpokenSpanInText(blockText, action.find);
      if (!block || !span) continue;
      // A spoken delete takes its leading space so no double space remains.
      const start =
        action.kind === 'delete' && blockText[span.start - 1] === ' '
          ? span.start - 1
          : span.start;

      editor.update((tx) => {
        const anchor = pointAt(block, [index], start);
        const focus = pointAt(block, [index], span.end);
        if (!anchor || !focus) return;
        authoredPropose(tx, { data });
        if (action.kind === 'format') {
          nodesSet(
            tx,
            action.mark === 'bold' ? { bold: true } : { italic: true },
            {
              at: { anchor, focus },
              match: isTextNode,
              split: true,
            }
          );
          return;
        }
        textDelete(tx, { at: { anchor, focus } });
        if (action.kind === 'replace') {
          const updated = nodesGet(tx, [index])?.[0];
          const at = updated && pointAt(updated, [index], span.start);
          if (at) textInsert(tx, action.replacement, { at });
        }
      });
      applied += 1;
    }

    setStatus(
      applied > 0
        ? `“${transcript}” → ${applied} tracked edit${applied === 1 ? '' : 's'}`
        : `No matching text for “${transcript}”`
    );
    setCommand('');
    commandRef.current = '';
  };

  const stopListening = () => {
    recognitionRef.current?.stop();
    recognitionRef.current = null;
    setListening(false);
    runCommand(commandRef.current);
  };

  const toggleDictation = async () => {
    if (listening) {
      stopListening();
      return;
    }
    if (onAuthorizeCapture && !(await onAuthorizeCapture())) {
      setStatus('Capture blocked until every participant consents');
      return;
    }
    const Recognition = getSpeechRecognition();
    if (!Recognition) {
      setStatus('Speech input is unavailable here. Type the command instead.');
      return;
    }
    const recognition = new Recognition();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = 'en-US';
    const controller = new AbortController();
    const { signal } = controller;
    recognition.addEventListener(
      'result',
      (event) => {
        const heard = Array.from(
          event.results,
          (result) => result[0]?.transcript
        )
          .join(' ')
          .trim();
        commandRef.current = heard;
        setCommand(heard);
      },
      { signal }
    );
    recognition.addEventListener(
      'error',
      () => {
        controller.abort();
        recognitionRef.current = null;
        setListening(false);
        setStatus('Microphone unavailable. Type the command instead.');
      },
      { signal }
    );
    recognitionRef.current = {
      stop: () => {
        controller.abort();
        recognition.stop();
      },
    };
    recognition.start();
    setListening(true);
    setStatus('Listening… press Stop to apply');
  };

  React.useEffect(() => () => recognitionRef.current?.stop(), []);

  return (
    <MeetingCitationContext.Provider value={citationContext}>
      <div
        className={cn(
          'flex h-full min-h-0 w-full flex-col overflow-hidden bg-background text-foreground',
          className
        )}
        data-slot="meeting-notes-workspace"
      >
        <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-3 py-2.5 sm:px-4">
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-base font-semibold tracking-tight">
              {meetingTitle}
            </h2>
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
              {subtitle && (
                <span className="text-muted-foreground">{subtitle}</span>
              )}
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 font-medium text-emerald-700 dark:text-emerald-400">
                <ShieldCheckIcon className="size-3" />
                {MEETING_CONSENT_LABEL[consentMode]}
              </span>
              <span className="rounded-full bg-muted px-2 py-0.5 font-medium text-muted-foreground">
                Zero audio stored
              </span>
              <span
                className={cn(
                  'inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium',
                  missing > 0
                    ? 'bg-amber-500/10 text-amber-700 dark:text-amber-400'
                    : 'bg-muted text-muted-foreground'
                )}
                data-slot="meeting-anchor-integrity"
              >
                {missing > 0 ? (
                  <TriangleAlertIcon className="size-3" />
                ) : (
                  <CheckIcon className="size-3" />
                )}
                {preserved} bold anchor{preserved === 1 ? '' : 's'} preserved
                {missing > 0 && ` · ${missing} changed`}
              </span>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <Button
              aria-pressed={listening}
              onClick={() => void toggleDictation()}
              size="sm"
              variant={listening ? 'destructive' : 'outline'}
            >
              {listening ? <SquareIcon /> : <MicIcon />}
              {listening ? 'Stop' : 'Dictate'}
            </Button>
            <Button onClick={enhance} size="sm">
              <PlateAiIcon />
              Enhance
            </Button>
            <Button
              aria-label="Toggle transcript"
              aria-pressed={drawerOpen}
              className="hidden lg:inline-flex"
              onClick={() => setDrawerOpen(!drawerOpen)}
              size="icon-sm"
              variant="ghost"
            >
              <ScrollTextIcon />
            </Button>
          </div>
        </header>

        <div
          className="flex border-b border-border text-sm lg:hidden"
          role="tablist"
        >
          {(['notes', 'transcript'] as const).map((panel) => (
            <button
              aria-selected={mobilePanel === panel}
              className="flex-1 py-2 font-medium text-muted-foreground capitalize aria-selected:border-b-2 aria-selected:border-foreground aria-selected:text-foreground"
              key={panel}
              onClick={() => setMobilePanel(panel)}
              role="tab"
              type="button"
            >
              {panel}
            </button>
          ))}
        </div>

        <div className="flex min-h-0 flex-1">
          <section
            className={cn(
              'relative flex min-w-0 flex-1 flex-col',
              mobilePanel === 'transcript' && 'hidden lg:flex'
            )}
          >
            <SuggestionReviewBar />
            <EditorFrame className="min-h-0 flex-1">
              <EditorContainer className="bg-background">
                <Editor
                  aria-label={`${meetingTitle} notes`}
                  className="mx-auto max-w-2xl px-5 pt-4 pb-16 text-[15px] leading-[1.7] sm:px-10 sm:pt-6 [&_h2]:mb-2 [&_h2]:text-xl [&_h2]:font-semibold"
                  variant="none"
                />
              </EditorContainer>
            </EditorFrame>
            <form
              className="border-t border-border bg-muted/30 px-3 py-2"
              onSubmit={(event) => {
                event.preventDefault();
                runCommand(command);
              }}
            >
              <div className="flex items-center gap-1.5">
                <Input
                  aria-label="Spoken or typed change"
                  className="h-8 bg-background text-sm"
                  onChange={(event) => {
                    commandRef.current = event.target.value;
                    setCommand(event.target.value);
                  }}
                  placeholder="Say or type a change, e.g. “Change 10 seats to 15 seats”"
                  value={command}
                />
                <Button
                  aria-label="Apply change"
                  disabled={!command.trim()}
                  size="icon-sm"
                  type="submit"
                  variant="outline"
                >
                  <CornerDownLeftIcon />
                </Button>
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs">
                {quickCommands.map((quick) => (
                  <button
                    className="rounded-full border border-border bg-background px-2 py-0.5 text-muted-foreground hover:text-foreground"
                    key={quick}
                    onClick={() => runCommand(quick)}
                    type="button"
                  >
                    {quick}
                  </button>
                ))}
                <span
                  aria-live="polite"
                  className="ml-auto truncate text-muted-foreground"
                >
                  {status}
                </span>
              </div>
            </form>
          </section>

          <aside
            aria-label="Transcript"
            className={cn(
              'flex min-h-0 w-full flex-col border-border bg-muted/20 lg:w-80 lg:border-l',
              mobilePanel === 'notes' && 'hidden',
              drawerOpen ? 'lg:flex' : 'lg:hidden'
            )}
          >
            <div className="flex flex-wrap items-center gap-1 border-b border-border px-3 py-2 text-xs">
              <span className="mr-1 font-medium">Transcript</span>
              {[null, ...speakers.map((speaker) => speaker.id)].map((id) => (
                <button
                  aria-pressed={speakerFilter === id}
                  className="rounded-full px-2 py-0.5 text-muted-foreground aria-pressed:bg-foreground aria-pressed:text-background"
                  key={id ?? 'all'}
                  onClick={() => setSpeakerFilter(id)}
                  type="button"
                >
                  {id === null ? 'All' : speakerName(id)}
                </button>
              ))}
            </div>
            <ol
              className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto p-2"
              ref={transcriptRef}
            >
              {visibleSegments.map((segment) => (
                <li
                  className="rounded-lg px-2 py-1.5 text-sm transition-colors data-[state=active]:bg-amber-500/15"
                  data-segment-id={segment.id}
                  data-state={
                    segment.id === activeSegmentId ? 'active' : 'inactive'
                  }
                  key={segment.id}
                >
                  <div className="mb-0.5 flex items-center gap-1.5 text-xs">
                    <span
                      className={cn(
                        'rounded-full px-1.5 py-px font-medium',
                        meetingSpeakerTone(speakers, segment.speakerId)
                      )}
                    >
                      {speakerName(segment.speakerId)}
                    </span>
                    <button
                      className="font-mono text-muted-foreground tabular-nums hover:text-foreground"
                      onClick={() => setActiveSegmentId(segment.id)}
                      type="button"
                    >
                      {formatTimestampMs(segment.startMs)}
                    </button>
                  </div>
                  <p className="text-foreground/90">{segment.text}</p>
                </li>
              ))}
            </ol>
          </aside>
        </div>
      </div>
    </MeetingCitationContext.Provider>
  );
}
