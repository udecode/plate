'use no memo';

import { cn } from 'cn';
import {
  createEditor,
  definePlugin,
  type ElementNode,
  type NodeJSON,
  schemaContribution,
} from 'platejs';
import {
  MEETING_CITATION_NODE_TYPE,
  type MeetingConsentMode,
  type MeetingSpeaker,
  type TranscriptSegment,
  formatTimestampMs,
} from 'platejs/labs/meeting-docs';
import { type EditorElementProps, EditorElement } from 'platejs/static';

import { BaseBasicBlocksKit } from '@/registry/components/editor/basic-blocks-spec';
import { BaseBasicMarksKit } from '@/registry/components/editor/basic-marks-spec';
import { EditorStatic } from '@/registry/components/editor/editor-shell';
import { BaseListKit } from '@/registry/components/editor/list-shell';
import { BaseLockKit } from '@/registry/components/editor/lock-config';
import { BaseReferenceKit } from '@/registry/components/editor/reference-shell';

export const MEETING_CITATION_TYPE = MEETING_CITATION_NODE_TYPE;

/**
 * Inline void citation pinned to one transcript turn. It is document content,
 * so it survives Accept and disappears with the rest of a rejected proposal.
 */
export const BaseMeetingCitationPlugin = definePlugin({
  key: MEETING_CITATION_TYPE,
  build() {
    return [
      schemaContribution(
        {
          element: {
            properties: {
              citationLabel: { kind: 'string', required: true },
              meetingId: { kind: 'string', required: true },
              segmentId: { kind: 'string', required: true },
              speakerId: { kind: 'string', required: true },
              speakerLabel: { kind: 'string', required: true },
              startMs: { kind: 'number', required: true },
            },
            type: MEETING_CITATION_TYPE,
            inline: true,
            void: true,
          },
        },
        MEETING_CITATION_TYPE
      ),
    ];
  },
});

export const MEETING_CONSENT_LABEL: Record<MeetingConsentMode, string> = {
  hipaa: 'HIPAA consent active',
  'one-party': 'One-party consent active',
  'two-party': 'Two-party consent active',
};

const SPEAKER_TONES = [
  'bg-sky-500/15 text-sky-700 dark:text-sky-300',
  'bg-violet-500/15 text-violet-700 dark:text-violet-300',
  'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  'bg-rose-500/15 text-rose-700 dark:text-rose-300',
];

export const meetingSpeakerTone = (
  speakers: readonly MeetingSpeaker[],
  speakerId: string
) => {
  const index = speakers.findIndex((speaker) => speaker.id === speakerId);

  return SPEAKER_TONES[Math.max(0, index) % SPEAKER_TONES.length];
};

export const meetingSegmentDomId = (meetingId: string, segmentId: string) =>
  `meeting-${meetingId}-${segmentId}`;

export const meetingCitationPillClassName =
  'mx-0.5 inline-flex items-center gap-1 rounded-full border border-border bg-muted/70 px-1.5 py-px align-baseline text-xs font-medium text-muted-foreground no-underline';

type MeetingCitationElementNode = ElementNode &
  Readonly<{
    citationLabel?: string;
    meetingId: string;
    segmentId: string;
    speakerLabel: string;
    startMs: number;
  }>;

export function MeetingCitationStatic(
  props: EditorElementProps<MeetingCitationElementNode>
) {
  const { element } = props;

  return (
    <EditorElement
      {...props}
      as="span"
      data-editor-value={element.citationLabel}
      data-slot="meeting-citation-static"
    >
      <a
        className={cn(meetingCitationPillClassName, 'hover:text-foreground')}
        href={`#${meetingSegmentDomId(element.meetingId, element.segmentId)}`}
      >
        <span className="font-mono tabular-nums">
          {formatTimestampMs(element.startMs)}
        </span>
        {element.speakerLabel}
      </a>
      {props.children}
    </EditorElement>
  );
}

export const MeetingCitationStaticKit = [
  BaseMeetingCitationPlugin.configure({
    component: MeetingCitationStatic,
  }),
];

export interface MeetingNotesWorkspaceStaticProps {
  consentMode: MeetingConsentMode;
  meetingId: string;
  meetingTitle: string;
  segments: readonly TranscriptSegment[];
  speakers: readonly MeetingSpeaker[];
  value: readonly NodeJSON[];
  className?: string;
  subtitle?: string;
}

/**
 * Server-rendered meeting notes: the accepted spec plus its diarized
 * transcript. Citations are anchor links into the transcript, so jumping to a
 * turn and highlighting it needs no client JavaScript.
 */
export function MeetingNotesWorkspaceStatic({
  className,
  consentMode,
  meetingId,
  meetingTitle,
  segments,
  speakers,
  subtitle,
  value,
}: MeetingNotesWorkspaceStaticProps) {
  const editor = createEditor({
    initialValue: value,
    plugins: [
      ...BaseBasicBlocksKit,
      ...BaseBasicMarksKit,
      ...BaseListKit,
      ...BaseLockKit,
      ...BaseReferenceKit,
      ...MeetingCitationStaticKit,
    ],
  });
  const visible = segments.filter((segment) => !segment.confidential);
  const nameOf = (speakerId: string) =>
    speakers.find((speaker) => speaker.id === speakerId)?.name ?? speakerId;

  return (
    <section
      aria-label={meetingTitle}
      className={cn(
        'flex w-full flex-col overflow-hidden rounded-xl border border-border bg-background text-foreground lg:flex-row',
        className
      )}
      data-slot="meeting-notes-workspace-static"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-3 p-4 sm:p-6">
        <header className="flex flex-col gap-2">
          <h2 className="text-lg font-semibold tracking-tight">
            {meetingTitle}
          </h2>
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {subtitle && (
              <span className="text-muted-foreground">{subtitle}</span>
            )}
            <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 font-medium text-emerald-700 dark:text-emerald-400">
              {MEETING_CONSENT_LABEL[consentMode]}
            </span>
            <span className="rounded-full bg-muted px-2 py-0.5 font-medium text-muted-foreground">
              Zero audio stored
            </span>
          </div>
        </header>
        <EditorStatic
          className="px-0 text-[15px] leading-relaxed [&_h2]:mt-2 [&_h2]:text-base [&_h2]:font-semibold"
          editor={editor}
          variant="none"
        />
      </div>

      <details
        className="group border-t border-border bg-muted/30 lg:w-80 lg:border-t-0 lg:border-l"
        open
      >
        <summary className="cursor-pointer list-none px-4 py-3 text-sm font-medium">
          Transcript{' '}
          <span className="text-muted-foreground tabular-nums">
            · {visible.length} turns
          </span>
        </summary>
        <ol className="flex flex-col gap-1 px-2 pb-3">
          {visible.map((segment) => (
            <li
              className="scroll-mt-4 rounded-lg px-2 py-1.5 text-sm target:bg-amber-500/15"
              id={meetingSegmentDomId(meetingId, segment.id)}
              key={segment.id}
            >
              <div className="mb-0.5 flex items-center gap-1.5 text-xs">
                <span
                  className={cn(
                    'rounded-full px-1.5 py-px font-medium',
                    meetingSpeakerTone(speakers, segment.speakerId)
                  )}
                >
                  {nameOf(segment.speakerId)}
                </span>
                <span className="font-mono text-muted-foreground tabular-nums">
                  {formatTimestampMs(segment.startMs)}
                </span>
              </div>
              <p className="text-foreground/90">{segment.text}</p>
            </li>
          ))}
        </ol>
      </details>
    </section>
  );
}
