import { PlayIcon, UsersIcon } from 'lucide-react';
import { sanitizeAudioButtonProps } from 'platejs/doc-audio';
import { EditorElement, type EditorElementProps } from 'platejs/static';
import * as React from 'react';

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
  'inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-border bg-background py-1 ps-1 pe-3 align-baseline text-xs leading-5 font-medium text-foreground shadow-2xs sm:text-[13px]';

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
  const content = (
    <>
      <span
        aria-hidden="true"
        className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground"
      >
        <PlayIcon className="size-2.5 translate-x-px fill-current" />
      </span>
      <span>{sanitized.label}</span>
      {sanitized.mode === 'overview' ? (
        <UsersIcon
          aria-hidden="true"
          className="size-3.5 text-muted-foreground"
        />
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
