import {
  type CodecEntry,
  type Editor,
  type EditorDocumentValue,
  type ElementNode,
  type MarkDecoration,
  type Point,
  definePlugin,
  htmlRule,
  markdownRule,
  plainTextRule,
  property,
  schemaContribution,
  isElementNode,
  isTextNode,
  childrenGet,
  decorationFacet,
  pluginStoreFacet,
  provide,
  getPluginStore,
  hasPlugin,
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
} from 'platejs/labs/doc-audio';

export { AUDIO_BUTTON_TYPE } from 'platejs/labs/doc-audio';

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
export const BaseAudioButtonPlugin = definePlugin({
  key: AUDIO_BUTTON_TYPE,
  build() {
    return [
      schemaContribution(
        {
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
                  typeof v === 'number' &&
                  Number.isFinite(v) &&
                  v >= 0.5 &&
                  v <= 2,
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
            type: AUDIO_BUTTON_TYPE,
            void: 'inline',
          },
        },
        AUDIO_BUTTON_TYPE
      ),
      htmlRule(AUDIO_BUTTON_TYPE, {
        decode: ({ element, preserve }: { element: any; preserve: any }) => {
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
        encode: ({
          content,
          node,
          preserve,
        }: {
          content: any;
          node: any;
          preserve: any;
        }) => {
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
      } as unknown as CodecEntry),
      markdownRule(AUDIO_BUTTON_TYPE, {
        decode: ({ marks, node }: { marks: any; node: any }) => {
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
              type: AUDIO_BUTTON_TYPE,
            };
          } catch {
            return undefined;
          }
        },
        encode: ({
          encodePhrasing,
          node,
          preserve,
        }: {
          encodePhrasing: any;
          node: any;
          preserve: any;
        }) => {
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
      } as unknown as CodecEntry),
      plainTextRule(AUDIO_BUTTON_TYPE, {
        encode: () => '',
      }),
    ];
  },
});

/**
 * View-local Document Audio plugin.
 * Paints transient paragraph-synced highlights with `static: false`
 * (zero undo/sync/export mutation).
 */
export const BaseDocAudioPlugin = definePlugin({
  key: 'docAudio',
  build() {
    return [
      provide(pluginStoreFacet, {
        key: 'docAudio',
        initialState: () => ({ ...createInitialDocAudioViewState() }),
      }),
      provide(decorationFacet, {
        decorate: {
          observe: ({ refresh, store }: { refresh: any; store: any }) =>
            store.subscribe(() => {
              refresh({ nodeKeys: 'all' });
            }),
          read: ({
            editor: view,
            entry,
            store,
          }: {
            editor: Editor;
            entry: any;
            store: any;
          }) => {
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
        pluginKey: 'docAudio',
      }),
    ];
  },
});

export function docAudioClearActiveCue(editor: Editor): void {
  if (!hasPlugin(editor, BaseDocAudioPlugin)) return;
  getPluginStore(editor, BaseDocAudioPlugin).set({
    activeBlockIds: [],
    activeCueIndex: -1,
    status: 'idle',
  });
}

export function docAudioRequestPlayback(
  editor: Editor,
  button: AudioButtonProps
): void {
  if (!hasPlugin(editor, BaseDocAudioPlugin)) return;
  const prevToken = getPluginStore(editor, BaseDocAudioPlugin).get(
    'requestToken'
  );
  getPluginStore(editor, BaseDocAudioPlugin).set({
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
  if (!hasPlugin(editor, BaseDocAudioPlugin)) return;
  getPluginStore(editor, BaseDocAudioPlugin).set({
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
