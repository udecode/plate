import {
  type Block,
  blockOf,
  cutRange,
  decoration,
  definePlugin,
  type DocumentJSON,
  type DOMPart,
  draw,
  type Editor,
  type EditorState,
  elementOf,
  getPluginStore,
  hasPlugin,
  htmlRule,
  isElementNode,
  markdownRule,
  type NodeKey,
  plainTextRule,
  pluginStoreFacet,
  provide,
  schemaContribution,
  span,
  speculativeLanes,
  type Transaction,
} from 'platejs';
import { AuthoredPlugin, projectAuthoredDocument } from 'platejs/authored';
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

const blocksOf = (reader: Editor | Transaction, root?: string): Block[] => {
  const { doc } = reader.state;
  const docRoot = root === 'main' ? undefined : root;
  const size = doc.size(docRoot);
  if (size <= 0) return [];
  const out: Block[] = [];
  for (const [key, at] of doc.nodes(span(0, size, docRoot))) {
    if (doc.resolve(at).length === 0) {
      const blk = elementOf(reader, key);
      if (blk) out.push(blk);
    }
  }
  return out;
};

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

/**
 * Projects a Plate document through `AuthoredPlugin`'s accepted view before
 * speech extraction so pending insertions and pending deletions never leak
 * into read-aloud or audio overviews.
 */
export function projectDocAudioDocument(
  document: DocumentJSON,
  editor?: Editor
):
  | { readonly document: DocumentJSON; readonly ok: true }
  | { readonly ok: false; readonly reason: string } {
  try {
    if (editor && hasPlugin(editor, AuthoredPlugin)) {
      return {
        document: projectAuthoredDocument(editor, 'original'),
        ok: true,
      };
    }
    return { document, ok: true };
  } catch {
    return { ok: false, reason: 'authored-projection-failed' };
  }
}

/**
 * Extracts speakable blocks from the accepted projection of a Plate document.
 */
export function extractAcceptedDocSpeechBlocks(
  document: DocumentJSON,
  options?: ExtractDocSpeechOptions,
  editor?: Editor
): readonly DocSpeechBlock[] {
  const projected = projectDocAudioDocument(document, editor);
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
              label: { kind: 'string', required: true },
              mode: { kind: 'string', validate: isDocAudioMode },
              speed: {
                kind: 'number',
                validate: (v): v is number =>
                  typeof v === 'number' &&
                  Number.isFinite(v) &&
                  v >= 0.5 &&
                  v <= 2,
              },
              targetTabId: { kind: 'string', validate: isValidDocAudioTabId },
              voiceStyle: { kind: 'string', validate: isDocAudioVoiceStyle },
            },
            type: AUDIO_BUTTON_TYPE,
            inline: true,
            void: true,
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
      }),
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
      }),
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
      decoration({
        pluginKey: 'docAudio',
        nodes: (
          state,
          { editor: view, host }
        ): Array<readonly [NodeKey, DOMPart]> => {
          if (!host) return [];
          const audioState = getPluginStore(view, BaseDocAudioPlugin).get();
          if (
            audioState.status === 'idle' ||
            audioState.activeBlockIds.length === 0
          ) {
            return [];
          }

          const activeSet = new Set(audioState.activeBlockIds);
          const viewRoot = audioState.activeRootKey || 'main';
          const docRoot = viewRoot === 'main' ? undefined : viewRoot;
          const topBlocks = blocksOf(view, docRoot);
          const decorations: Array<readonly [NodeKey, DOMPart]> = [];
          const highlightSpec = draw({
            attrs: {
              'data-doc-audio-active': 'true',
              'data-doc-audio-cue': String(audioState.activeCueIndex),
            },
            className:
              'rounded-[2px] bg-amber-200/70 transition-colors dark:bg-amber-400/25',
            tag: 'span',
          });

          for (let topIndex = 0; topIndex < topBlocks.length; topIndex += 1) {
            const topBlk = topBlocks[topIndex];
            const topId =
              typeof topBlk.node.id === 'string' && topBlk.node.id.trim()
                ? topBlk.node.id.trim()
                : null;
            if (
              (topId !== null && activeSet.has(topId)) ||
              activeSet.has(`${viewRoot}:${topIndex}`)
            ) {
              if (topBlk.end > topBlk.start) {
                for (const [blockKey, from, to] of cutRange(
                  state,
                  span(topBlk.start, topBlk.end, topBlk.root)
                )) {
                  decorations.push([
                    blockKey,
                    { kind: 'mark', from, to, spec: highlightSpec },
                  ]);
                }
              }
              continue;
            }

            const parentId = topId ?? `${viewRoot}:${topIndex}`;
            let rowIndex = 0;
            for (const [nestedKey, , nestedNode] of state.doc.nodes(
              span(topBlk.start, topBlk.end, docRoot)
            )) {
              if (!isElementNode(nestedNode)) continue;
              const nestedId =
                typeof nestedNode.id === 'string' && nestedNode.id.trim()
                  ? nestedNode.id.trim()
                  : null;
              const isRow =
                nestedNode.type === 'tableRow' || nestedNode.type === 'tr';
              const rowKey = isRow ? `${parentId}:r${rowIndex}` : null;
              if (isRow) rowIndex += 1;
              if (
                (nestedId !== null && activeSet.has(nestedId)) ||
                (rowKey !== null && activeSet.has(rowKey))
              ) {
                const nestedBlk = elementOf(state, nestedKey);
                if (nestedBlk && nestedBlk.end > nestedBlk.start) {
                  for (const [blockKey, from, to] of cutRange(
                    state,
                    span(nestedBlk.start, nestedBlk.end, nestedBlk.root)
                  )) {
                    decorations.push([
                      blockKey,
                      { kind: 'mark', from, to, spec: highlightSpec },
                    ]);
                  }
                }
              }
            }
          }

          return decorations;
        },
        observe: ({ editor: view, refresh }): (() => void) =>
          getPluginStore(view, BaseDocAudioPlugin).subscribe(() => {
            refresh([]);
          }),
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

export function docAudioDictationNodes(
  state: EditorState,
  editor: Editor,
  widgetName: string
): Array<readonly [NodeKey, DOMPart]> {
  const out: Array<readonly [NodeKey, DOMPart]> = [];
  for (const snapshot of speculativeLanes(editor)) {
    if (
      snapshot.status !== 'active' ||
      !snapshot.id.startsWith(DOC_AUDIO_SPECULATIVE_LANE_PREFIX) ||
      typeof snapshot.tail !== 'string' ||
      !snapshot.tail.length
    ) {
      continue;
    }
    const line = blockOf(state, snapshot.at.focus);
    if (!line) continue;
    out.push([
      line.key,
      {
        at: snapshot.at.focus.pos - line.start,
        key: `${widgetName}:${snapshot.id}`,
        kind: 'widget',
      },
    ]);
  }
  return out;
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
