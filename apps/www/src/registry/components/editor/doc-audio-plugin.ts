import {
  type Editor,
  type EditorDocumentValue,
  type ElementNode,
  type MarkDecoration,
  type Point,
  definePlugin,
  property,
  isElementNode,
  isTextNode,
  childrenGet,
} from 'platejs';
import { projectAuthoredDocument } from 'platejs/authored';
import {
  AUDIO_BUTTON_TYPE,
  type AudioButtonProps,
  type DocAudioMode,
  type DocAudioVoiceStyle,
  type DocSpeechBlock,
  type ExtractDocSpeechOptions,
  clampDocAudioSpeed,
  extractDocSpeechBlocks,
  isDocAudioMode,
  isDocAudioVoiceStyle,
  isValidDocAudioTabId,
  sanitizeAudioButtonProps,
} from 'platejs/doc-audio';

export { AUDIO_BUTTON_TYPE } from 'platejs/doc-audio';

export const DOC_AUDIO_SPECULATIVE_LANE_PREFIX = 'doc-audio-dictation:';

export type DocAudioPlaybackStatus = 'idle' | 'paused' | 'playing';

export interface DocAudioViewState {
  readonly activeBlockIds: readonly string[];
  readonly activeCueIndex: number;
  readonly activeRootKey: string;
  readonly requestPlay: AudioButtonProps | null;
  readonly requestToken: number;
  readonly status: DocAudioPlaybackStatus;
}

const createInitialDocAudioViewState = (): DocAudioViewState => ({
  activeBlockIds: [],
  activeCueIndex: -1,
  activeRootKey: 'main',
  requestPlay: null,
  requestToken: 0,
  status: 'idle',
});

const buildDocAudioRange = (
  path: readonly number[],
  textLength: number,
  rootKey: string
) => {
  const anchor: Point =
    rootKey === 'main'
      ? { offset: 0, path: [...path] }
      : { offset: 0, path: [...path], root: rootKey };
  const focus: Point =
    rootKey === 'main'
      ? { offset: textLength, path: [...path] }
      : { offset: textLength, path: [...path], root: rootKey };
  return { anchor, focus };
};

const collectMatchingBlockIds = (
  children: readonly unknown[],
  path: readonly number[],
  rootKey: string
): readonly string[] => {
  const ids: string[] = [];
  const topIndex = path[0];
  if (typeof topIndex !== 'number') return ids;
  const topNode = children[topIndex];
  if (isElementNode(topNode)) {
    const rawId = (topNode as ElementNode & { id?: unknown }).id;
    if (typeof rawId === 'string' && rawId.trim()) {
      ids.push(rawId.trim());
    }
    ids.push(`${rootKey}:${topIndex}`);
    // Walk down along path for nested table rows / callouts / toggles
    let current: unknown = topNode;
    for (let depth = 1; depth < path.length - 1; depth++) {
      const idx = path[depth];
      if (
        typeof idx === 'number' &&
        isElementNode(current) &&
        Array.isArray(current.children) &&
        idx < current.children.length
      ) {
        current = current.children[idx];
        if (isElementNode(current)) {
          const nestedId = (current as ElementNode & { id?: unknown }).id;
          if (typeof nestedId === 'string' && nestedId.trim()) {
            ids.push(nestedId.trim());
          }
          if (current.type === 'tableRow' || current.type === 'tr') {
            const parentId =
              typeof rawId === 'string' && rawId.trim()
                ? rawId.trim()
                : `${rootKey}:${topIndex}`;
            ids.push(`${parentId}:r${idx}`);
          }
        }
      }
    }
  }
  return ids;
};

/**
 * Projects a Plate document through `AuthoredPlugin`'s accepted view before
 * speech extraction so pending insertions and pending deletions never leak
 * into read-aloud or audio overviews.
 */
export function projectDocAudioDocument(
  document: EditorDocumentValue
):
  | { readonly document: EditorDocumentValue; readonly ok: true }
  | { readonly ok: false; readonly reason: string } {
  try {
    const projected = projectAuthoredDocument(document, {
      projection: 'accepted',
    });
    if (projected.ok) {
      return { document: projected.document, ok: true };
    }
    return { ok: false, reason: 'authored-projection-failed' };
  } catch {
    return { document, ok: true };
  }
}

/**
 * Extracts speakable blocks from the accepted projection of a Plate document.
 */
export function extractAcceptedDocSpeechBlocks(
  document: EditorDocumentValue,
  options?: ExtractDocSpeechOptions
): readonly DocSpeechBlock[] {
  const projected = projectDocAudioDocument(document);
  if (!projected.ok) return [];
  return extractDocSpeechBlocks(projected.document, options);
}

const AUDIO_BUTTON_MARKDOWN_PREFIX = 'audio-button:';

/**
 * Intent-only inline `audioButton` element plugin (`void: 'inline'`).
 * Persists only logical playback intent (`label`, `mode`, `targetTabId`,
 * `voiceStyle`, `speed`) — zero raw audio URLs, cache keys, or server receipts.
 */
export const BaseAudioButtonPlugin = definePlugin(AUDIO_BUTTON_TYPE, {
  formats: ({ defineFormats, schema: { type } }) =>
    defineFormats({
      html: {
        decode: ({ element, preserve }) => {
          preserve(
            'data-audio-button',
            'data-label',
            'data-mode',
            'data-speed',
            'data-target-tab-id',
            'data-voice-style'
          );
          return {
            ...sanitizeAudioButtonProps({
              label:
                element.getAttribute('data-label') ?? element.textContent ?? '',
              mode: element.getAttribute('data-mode') ?? 'summary',
              speed: Number(element.getAttribute('data-speed') ?? '1'),
              targetTabId:
                element.getAttribute('data-target-tab-id') ?? undefined,
              voiceStyle:
                element.getAttribute('data-voice-style') ?? 'narrator',
            }),
            children: [{ text: '' }],
          };
        },
        encode: ({ content, node, preserve }) => {
          preserve('label', 'mode', 'speed', 'targetTabId', 'voiceStyle');
          const sanitized = sanitizeAudioButtonProps(node);
          return {
            attributes: {
              'data-audio-button': 'true',
              'data-label': sanitized.label,
              'data-mode': sanitized.mode,
              'data-speed': String(sanitized.speed ?? 1),
              ...(sanitized.targetTabId
                ? { 'data-target-tab-id': sanitized.targetTabId }
                : {}),
              'data-voice-style': sanitized.voiceStyle ?? 'narrator',
            },
            children: [content, { text: sanitized.label }],
            tag: 'span',
          };
        },
        match: [{ attributes: { 'data-audio-button': true }, tag: 'span' }],
        priority: 25,
      },
      markdown: {
        decode: ({ marks, node }) => {
          if (!node.url.startsWith(AUDIO_BUTTON_MARKDOWN_PREFIX)) {
            return undefined;
          }
          try {
            const raw = JSON.parse(
              decodeURIComponent(
                node.url.slice(AUDIO_BUTTON_MARKDOWN_PREFIX.length)
              )
            ) as Record<string, unknown>;
            return {
              ...sanitizeAudioButtonProps(raw),
              children: [{ ...marks, text: '' }],
              type,
            };
          } catch {
            return undefined;
          }
        },
        encode: ({ encodePhrasing, node, preserve }) => {
          preserve('label', 'mode', 'speed', 'targetTabId', 'voiceStyle');
          const sanitized = sanitizeAudioButtonProps(node);
          return {
            children: encodePhrasing([{ text: sanitized.label }]),
            type: 'link' as const,
            url: `${AUDIO_BUTTON_MARKDOWN_PREFIX}${encodeURIComponent(JSON.stringify(sanitized))}`,
          };
        },
        node: 'link',
        // Priority 14 stays distinct from BaseDropdownChipPlugin (13), citation (12), reference (11), mention (10), and link (0).
        priority: 14,
      },
      plainText: {
        encode: () => '',
      },
    }),
  schema: {
    element: {
      properties: {
        label: property.string({ required: true }),
        mode: property.string({
          default: 'summary',
          validate: isDocAudioMode,
          validationVersion: 1,
        }),
        speed: property.number({
          default: 1,
          validate: (v): v is number =>
            typeof v === 'number' && Number.isFinite(v) && v >= 0.5 && v <= 2,
          validationVersion: 1,
        }),
        targetTabId: property.string({
          validate: isValidDocAudioTabId,
          validationVersion: 1,
        }),
        voiceStyle: property.string({
          default: 'narrator',
          validate: isDocAudioVoiceStyle,
          validationVersion: 1,
        }),
      },
      void: 'inline',
    },
  },
});

/**
 * View-local Document Audio plugin.
 * Paints transient paragraph-synced highlights with `static: false`
 * (zero undo/sync/export mutation).
 */
export const BaseDocAudioPlugin = definePlugin('docAudio', {
  decorate: {
    observe: ({ refresh, store }) =>
      store.subscribe(() => {
        refresh({ nodeKeys: 'all' });
      }),
    read: ({ editor: view, entry, store }) => {
      const decorations: MarkDecoration[] = [];
      const [node, path] = entry;
      if (!isTextNode(node) || node.text.length === 0) {
        return decorations;
      }

      const audioState = store.get();
      if (
        audioState.status === 'idle' ||
        audioState.activeBlockIds.length === 0
      ) {
        return decorations;
      }

      const viewRoot = view.state.root ?? 'main';
      if (viewRoot !== audioState.activeRootKey) {
        return decorations;
      }

      const candidateIds = collectMatchingBlockIds(
        childrenGet(view),
        path,
        viewRoot
      );
      const isActive = candidateIds.some((id) =>
        audioState.activeBlockIds.includes(id)
      );
      if (!isActive) return decorations;

      const highlight: MarkDecoration = {
        attributes: {
          className:
            'rounded-[2px] bg-amber-200/70 transition-colors dark:bg-amber-400/25',
          'data-doc-audio-active': 'true',
          'data-doc-audio-cue': String(audioState.activeCueIndex),
        },
        key: `doc-audio:${viewRoot}:${path.join('.')}`,
        range: buildDocAudioRange(path, node.text.length, viewRoot),
      };
      decorations.push(highlight);
      return decorations;
    },
    static: false,
  },
  initialState: createInitialDocAudioViewState,
});

export function docAudioClearActiveCue(editor: Editor): void {
  const docAudio = editor.plugin(BaseDocAudioPlugin);
  if (!docAudio.installed) return;
  docAudio.store.set({
    activeBlockIds: [],
    activeCueIndex: -1,
    status: 'idle',
  });
}

export function docAudioRequestPlayback(
  editor: Editor,
  button: AudioButtonProps
): void {
  const docAudio = editor.plugin(BaseDocAudioPlugin);
  if (!docAudio.installed) return;
  const prevToken = docAudio.store.get('requestToken');
  docAudio.store.set({
    requestPlay: {
      ...button,
      speed: clampDocAudioSpeed(button.speed),
    },
    requestToken: prevToken + 1,
  });
}

export function docAudioSetActiveCue(
  editor: Editor,
  next: {
    readonly blockIds: readonly string[];
    readonly cueIndex: number;
    readonly rootKey: string;
    readonly status: DocAudioPlaybackStatus;
  }
): void {
  const docAudio = editor.plugin(BaseDocAudioPlugin);
  if (!docAudio.installed) return;
  docAudio.store.set({
    activeBlockIds: [...next.blockIds],
    activeCueIndex: next.cueIndex,
    activeRootKey: next.rootKey,
    status: next.status,
  });
}

export type AudioButtonElementType = {
  readonly children: readonly [{ readonly text: '' }];
  readonly label: string;
  readonly mode: DocAudioMode;
  readonly speed?: number;
  readonly targetTabId?: string;
  readonly type: typeof AUDIO_BUTTON_TYPE;
  readonly voiceStyle?: DocAudioVoiceStyle;
};
