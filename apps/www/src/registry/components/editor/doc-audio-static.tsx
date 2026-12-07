import { EditorElement, type EditorElementProps } from 'platejs/static';
import * as React from 'react';

import { sanitizeAudioButtonProps } from '@/registry/lib/doc-audio-engine';

import { BaseAudioButtonPlugin, BaseDocAudioPlugin } from './doc-audio-plugin';

export interface AudioButtonElementStaticProps extends EditorElementProps<
  typeof BaseAudioButtonPlugin
> {
  readonly resolvePlaybackHref?: (props: {
    readonly mode: string;
    readonly targetTabId?: string;
  }) => string | undefined;
}

const AUDIO_BUTTON_PILL_CLASS =
  'inline-flex items-center gap-1.5 rounded-full border border-border bg-background px-2.5 py-0.5 align-baseline text-xs font-medium text-foreground shadow-2xs';

/**
 * Zero-JS RSC static renderer for inline `audioButton` nodes.
 * Renders a compact accessible playback pill referencing logical intent only
 * (never leaking raw cache keys or unauthenticated R2 URLs).
 */
export function AudioButtonElementStatic(props: AudioButtonElementStaticProps) {
  const { resolvePlaybackHref, ...elementProps } = props;
  const sanitized = sanitizeAudioButtonProps(props.element);
  const href = resolvePlaybackHref?.({
    mode: sanitized.mode,
    targetTabId: sanitized.targetTabId,
  });
  const modeBadge =
    sanitized.mode === 'overview'
      ? 'Overview'
      : sanitized.mode === 'read-aloud'
        ? 'Read aloud'
        : 'Summary';

  const content = (
    <>
      <span
        aria-hidden="true"
        className="inline-flex size-4 items-center justify-center rounded-full bg-primary text-xs text-primary-foreground"
      >
        ▶
      </span>
      <span>{sanitized.label}</span>
      <span className="rounded bg-muted px-1 py-0.5 font-mono text-xs text-muted-foreground">
        {modeBadge}
      </span>
      {sanitized.targetTabId ? (
        <span className="text-xs text-muted-foreground">
          @{sanitized.targetTabId}
        </span>
      ) : null}
    </>
  );

  return (
    <EditorElement
      {...elementProps}
      as="span"
      attributes={{
        ...elementProps.attributes,
        'data-mode': sanitized.mode,
        'data-slot': 'audio-button-static',
        ...(sanitized.targetTabId
          ? { 'data-target-tab-id': sanitized.targetTabId }
          : {}),
      }}
      className="mx-0.5 inline-block align-baseline"
    >
      {href ? (
        <a className={`${AUDIO_BUTTON_PILL_CLASS} no-underline`} href={href}>
          {content}
        </a>
      ) : (
        <span className={AUDIO_BUTTON_PILL_CLASS}>{content}</span>
      )}
      {props.children}
    </EditorElement>
  );
}

export const AudioButtonStaticKit = [
  BaseAudioButtonPlugin.configure({ component: AudioButtonElementStatic }),
];

export const BaseDocAudioKit = [...AudioButtonStaticKit, BaseDocAudioPlugin];
