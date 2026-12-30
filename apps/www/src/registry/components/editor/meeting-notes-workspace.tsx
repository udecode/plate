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
  type Block,
  byId,
  deleteRange,
  type Editor as PlateEditor,
  type ElementNode,
  elementOf,
  insertBlocks,
  insertText,
  isElementNode,
  type NodeJSON,
  replace,
  setMark,
  span,
  type Transaction,
  valueOf,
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

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

const blocksOf = (
  reader: PlateEditor | Transaction,
  root?: string
): Block[] => {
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

type MeetingCitationContextValue = Readonly<{
  activeSegmentId: string | null;
  selectSegment: (segmentId: string) => void;
}>;

const MeetingCitationContext =
  React.createContext<MeetingCitationContextValue | null>(null);

export const MeetingCitationPlugin = BaseMeetingCitationPlugin;

type MeetingCitationElementNode = ElementNode &
  Readonly<{
    citationLabel?: string;
    meetingId: string;
    segmentId: string;
    speakerLabel: string;
    startMs: number;
  }>;

export function MeetingCitationElement(
  props: EditorElementProps<MeetingCitationElementNode>
) {
  const { element } = props;
  const context = React.useContext(MeetingCitationContext);
  const active = context?.activeSegmentId === element.segmentId;

  return (
    <EditorElement
      {...props}
      as="span"
      className={cn('inline-block align-baseline', inlineSuggestionVariants())}
      contentEditable={false}
      data-editor-value={element.citationLabel}
      data-slot="meeting-citation"
      data-state={active ? 'active' : 'inactive'}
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
  const [baseline] = React.useState(() => valueOf(editor));
  const anchors = useEditorSelector(
    (current) => {
      const result = verifyBoldAnchorsPreserved(baseline, valueOf(current));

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
      document: valueOf(editor),
      meetingId,
      segments,
      speakers,
      wikilinkTargets,
    });
    let proposed = 0;

    // One update per block keeps one propose() and one provenance per card.
    for (const item of plan.enhancements) {
      authoredPropose(
        editor,
        (tx) => {
          const key = byId(tx, item.blockId);
          const blk = key ? elementOf(tx, key) : null;
          if (!blk) return;
          const cited = blk.node.children.some(
            (child) =>
              isElementNode(child) && child.type === MEETING_CITATION_TYPE
          );
          if (cited) return;

          replace(tx, blk.end, blk.end, blk.root, [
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
          ]);
          proposed += 1;
        },
        {
          data: buildMeetingAuthoredData(item.provenance),
        }
      );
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
      const blocks = valueOf(editor).children;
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
        if (!previous || !isElementNode(previous)) continue;
        authoredPropose(
          editor,
          (tx) => {
            const node: NodeJSON = {
              children: [{ text: capitalize(action.text) }],
              ...(previous.indent !== undefined
                ? { indent: previous.indent }
                : {}),
              ...(previous.listType !== undefined
                ? { listType: previous.listType }
                : {}),
              type: previous.type,
            };
            const target = blocksOf(tx)[index];
            if (target) {
              insertBlocks(tx, [node], target.key, 'after');
            } else {
              replace(tx, 0, 0, 'main', [node]);
            }
          },
          { data }
        );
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
      const foundSpan = block && findSpokenSpanInText(blockText, action.find);
      if (!block || !foundSpan) continue;
      // A spoken delete takes its leading space so no double space remains.
      const start =
        action.kind === 'delete' && blockText[foundSpan.start - 1] === ' '
          ? foundSpan.start - 1
          : foundSpan.start;

      authoredPropose(
        editor,
        (tx) => {
          const blk = blocksOf(tx)[index];
          if (!blk) return;
          const fromPos = Math.min(blk.end, blk.start + start);
          const toPos = Math.min(blk.end, blk.start + foundSpan.end);
          if (action.kind === 'format') {
            setMark(
              tx,
              action.mark === 'bold' ? 'bold' : 'italic',
              true,
              span(fromPos, toPos, blk.root)
            );
            return;
          }
          if (toPos > fromPos) {
            deleteRange(tx, span(fromPos, toPos, blk.root));
          }
          if (action.kind === 'replace') {
            insertText(
              tx,
              action.replacement,
              span(fromPos, fromPos, blk.root)
            );
          }
        },
        { data }
      );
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
