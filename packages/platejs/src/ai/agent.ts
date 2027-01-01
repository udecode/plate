import {
  type AgentBlock,
  type AgentToolContext,
  type AgentTool,
  agentToolFacet,
  type Editor,
  facet,
  type Json,
  suggestionFacet,
} from '../core';
import { createActivity } from './activity';
import { isSmall, refuse, schemaFault } from './content';
import { draft } from './draft';
import {
  blockAround,
  blockIn,
  lensOf,
  type Target,
  withoutCommentMarks,
} from './shown';
import { coreTools, offered } from './tools';
import type {
  AIEdit,
  AIReadQuery,
  AIRefusal,
  AITarget,
  AITool,
  AIToolResult,
  AIWriteOptions,
  AIWritten,
  EditorAI,
  EditorAIOptions,
} from './types';
import { describe, digest, read, revisionOf, viewOf } from './view';
import { changedSince, confineTo, editBlocks, type Owner } from './write';

/** Ends a tool from inside of it. */
class ToolRefusalError extends Error {
  override readonly name = 'ToolRefusalError';
  readonly refusal: AIRefusal;
  constructor(refusal: AIRefusal) {
    super(refusal.reason);
    this.refusal = refusal;
  }
}
const isPromise = <T>(value: Promise<T> | T): value is Promise<T> =>
  value instanceof Promise;

function withdraw(owner: Owner, id: string): AIRefusal | AIWritten {
  const { authorId, editor, lens } = owner;
  const [port] = facet(editor, suggestionFacet);
  const view = viewOf(editor, lens);
  if (!port || !view.pending.has(id)) {
    return refuse('not_found', `There is no suggestion "${id}".`);
  }
  if (port.about(editor, id).authorId !== authorId) {
    return refuse('denied', 'The suggestion is from somebody else.');
  }
  return port.withdraw(editor, id).ok
    ? { ok: true, blocks: changedSince(owner, view, []), changeId: id }
    : refuse('denied', 'Something else was built on the suggestion.');
}

const agentBlock = (block: Target | null): AgentBlock | null =>
  block && {
    ...block,
    node: withoutCommentMarks(block.node),
    revision: revisionOf(block),
  };
/** What a tool of a plugin or of the app can see. It is looked up when it is asked for, as the document changes. */
function contextFor(
  owner: Owner,
  signal: AbortSignal | undefined
): AgentToolContext {
  const { authorId, editor, lens, options } = owner;
  const isConfined = lensOf(editor, lens) !== null;
  return {
    access: options.access ?? 'suggest',
    authorId,
    block: (id, root) => agentBlock(blockIn(viewOf(editor, lens), id, root)),
    blockAt: (key) => agentBlock(blockAround(viewOf(editor, lens), key)),
    confine: confineTo(owner),
    editor,
    isConfined,
    isShown(id) {
      const [port] = facet(editor, suggestionFacet);
      const isPending = [...(port?.ledger(editor).proposals() ?? [])].some(
        (proposal) => proposal.id === id && proposal.status === 'pending'
      );
      return isPending ? viewOf(editor, lens).pending.has(id) : !isConfined;
    },
    project: (value) => lensOf(editor, lens)?.projectValue(value) ?? value,
    refuse(code, reason, blockId) {
      throw new ToolRefusalError(refuse(code, reason, blockId));
    },
    signal,
    get value() {
      return viewOf(editor, lens).value;
    },
  };
}

/** Remembers what was written under a key, so that a retry does not write twice. */
function createKeys(owner: Owner) {
  const own = new Map<string, AIToolResult>();
  const { authorId, editor, lens, options } = owner;
  const store = options.keys ?? {
    get: (key: string) => own.get(key),
    set: (key: string, result: AIToolResult) => void own.set(key, result),
  };
  const labelOf = (key: string) => `${key}:call`;
  /**
   * What was written, with the blocks as they read now. Blocks without an id have the same names in each part of the
   * document, so the parts that the call names go first.
   */
  const again = (result: AIToolResult, input: unknown): AIToolResult => {
    if (!result.ok || !('changeId' in result)) return result;
    const view = viewOf(editor, lens);
    const { edits, target } = input as Readonly<{
      edits?: readonly AIEdit[];
      target?: AITarget;
    }>;
    const roots = new Set([
      ...(edits ?? [target]).map((each) => each?.root ?? 'main'),
      'main',
      ...Object.keys(view.value.roots ?? {}),
    ]);
    const blocks = result.blocks.flatMap(({ id }) => {
      for (const root of roots) {
        const block = blockIn(view, id, root);
        if (block) return describe(editor, view, owner, block);
      }
      return [];
    });
    return { ...result, blocks };
  };
  const callOf = (name: string, input: unknown): AIToolResult => ({
    ok: true,
    value: digest([authorId, options.access ?? 'suggest', name, input as Json]),
  });
  const mismatch = (
    label: AIToolResult | undefined,
    call: AIToolResult
  ): AIRefusal | null =>
    label && digest(label) !== digest(call)
      ? refuse('invalid', 'The key was used for something else already.')
      : null;
  return {
    /** For a call that waits anyway. */
    async run(
      key: string,
      name: string,
      input: Json,
      work: () => Promise<AIToolResult>
    ): Promise<AIToolResult> {
      const call = callOf(name, input);
      const label = await store.get(labelOf(key));
      const denied = mismatch(label, call);
      if (denied) return denied;
      const known = await store.get(key);
      if (known) return again(known, input);
      const result = await work();
      if (result.ok) {
        await store.set(labelOf(key), call);
        await store.set(key, result);
      }
      return result;
    },
    /** For a call that answers at once, which a store that takes time cannot serve. */
    now(
      key: string | undefined,
      name: string,
      input: unknown,
      work: () => AIRefusal | AIWritten
    ): AIRefusal | AIWritten {
      if (key === undefined) return work();
      const call = callOf(name, input);
      const label = store.get(labelOf(key));
      if (isPromise(label)) {
        return refuse('invalid', 'These keys take time to look up. Use run().');
      }
      const denied = mismatch(label, call);
      if (denied) return denied;
      const known = store.get(key);
      if (isPromise(known)) {
        return refuse('invalid', 'These keys take time to look up. Use run().');
      }
      if (known) return again(known, input) as AIRefusal | AIWritten;
      const result = work();
      if (result.ok) {
        void store.set(labelOf(key), call);
        void store.set(key, result);
      }
      return result;
    },
  };
}

const parts =
  /*#__PURE__*/
  new WeakMap<EditorAI, readonly [editor: Editor, options: EditorAIOptions]>();
/** The same agent without the right to change the document. Null when it was not made here. */
export function suggestOnly(ai: EditorAI): EditorAI | null {
  const known = parts.get(ai);
  // A copy would keep the tools and the blocks as they are now, and `useEditorAI` changes them.
  return known
    ? createEditorAI(
        known[0],
        Object.create(known[1], { access: { value: 'suggest' } })
      )
    : null;
}

/** Lets a model read and write a document, as far as the lens and `access` go. */
export function createEditorAI(
  editor: Editor,
  options: EditorAIOptions
): EditorAI {
  const { allow, authorId, lens, onTrace } = options;
  if (lens !== 'allow-all' && !lens?.['~lens.handle']) {
    throw new TypeError('createEditorAI needs a lens, or "allow-all".');
  }
  if (!authorId) throw new TypeError('createEditorAI needs an authorId.');
  const owner: Owner = {
    authorId,
    get blocks() {
      return options.blocks;
    },
    editor,
    lens,
    options,
  };
  const activity = createActivity(editor);
  const keys = createKeys(owner);
  const running = new Map<string, Promise<AIToolResult>>();
  let last: Promise<unknown> = Promise.resolve();

  const canOnlyRead = (): boolean => !!lensOf(editor, lens)?.readOnly;
  const toolsNow = (
    isReadOnly?: boolean
  ): ReadonlyMap<string, AITool | AgentTool> =>
    offered(
      coreTools(options, facet(editor, suggestionFacet).length > 0),
      [
        ...facet(editor, agentToolFacet).filter(
          ({ isOffered }) => !isOffered || isOffered(editor)
        ),
        ...(options.tools ?? []),
      ],
      options,
      isReadOnly
    );
  const editNow = (edits: readonly AIEdit[], more: AIWriteOptions = {}) =>
    keys.now(more.key, 'editor_edit', { edits, ...more }, () =>
      editBlocks(owner, edits, more)
    );
  const work = async (
    tool: AITool | AgentTool,
    input: Json,
    signal: AbortSignal | undefined
  ): Promise<AIToolResult> => {
    if (tool.effect !== 'read' && canOnlyRead()) {
      return refuse('denied', 'This agent may only read.');
    }
    if ('run' in tool) {
      const value = await tool.run(contextFor(owner, signal), input);
      return { ok: true, value };
    }
    if (tool.name === 'editor_read') {
      return read(editor, owner, input as AIReadQuery);
    }
    if (tool.name === 'editor_edit') {
      const { edits, ...more } = input as unknown as AIWriteOptions &
        Readonly<{ edits: readonly AIEdit[] }>;
      return editBlocks(owner, edits, more);
    }
    return withdraw(owner, (input as { changeId: string }).changeId);
  };
  /** Shows where the agent is. */
  const point = (tool: AITool, result: AIToolResult): void => {
    if (!result.ok || !('blocks' in result)) return;
    const id = result.blocks.at(-1)?.id;
    const block = id === undefined ? null : blockIn(viewOf(editor, lens), id);
    if (!block?.key || !editor.state.doc.node(block.key)) return;
    activity.set({
      label: tool.name,
      selection: { keys: [block.key], kind: 'node' },
      state: tool.effect === 'read' ? 'reading' : 'writing',
    });
  };
  const call = async (
    tool: AITool | AgentTool,
    input: Json,
    { key, signal }: Readonly<{ key?: string; signal?: AbortSignal }>
  ): Promise<AIToolResult> => {
    const { effect, name } = tool;
    const isStopped = () => refuse('aborted', 'The call was stopped.');
    const isAllowed =
      !allow ||
      (await allow(
        { effect, input, name, ...(key !== undefined && { key }) },
        { ...(signal && { signal }) }
      ));
    if (signal?.aborted) return isStopped();
    if (!isAllowed) {
      return refuse('denied', `The call of "${name}" was not allowed.`);
    }
    const run = () => work(tool, input, signal);
    return key === undefined || effect === 'read'
      ? run()
      : keys.run(key, name, input, run);
  };

  const ai: EditorAI = {
    activity,
    draft(target) {
      const made = draft(owner, target);
      return made.ok
        ? {
            ...made,
            finish: (more = {}) =>
              keys.now(
                more.key,
                'draft',
                { ...more, nodes: made.snapshot().nodes, target },
                () => made.finish(more)
              ),
          }
        : made;
    },
    edit: editNow,
    read: (query) => read(editor, owner, query),
    run(name, input, { key, signal } = {}) {
      const tool = toolsNow().get(name);
      if (!tool) {
        return Promise.resolve(
          refuse('not_found', `There is no tool "${name}".`)
        );
      }
      const fault = isSmall(input)
        ? schemaFault(tool.input, input)
        : 'The input is too large.';
      if (fault) return Promise.resolve(refuse('invalid', fault));
      const { effect } = tool;
      const id = key === undefined ? null : `${name} ${key}`;
      const same = id === null ? undefined : running.get(id);
      const trace = (
        event: Omit<
          Parameters<NonNullable<typeof onTrace>>[0],
          'authorId' | 'tool'
        >
      ) => onTrace?.({ authorId, tool: name, ...event });
      const start = async (): Promise<AIToolResult> => {
        const from = performance.now();
        trace({ status: 'started' });
        let result: AIToolResult;
        try {
          result = signal?.aborted
            ? refuse('aborted', 'The call was stopped.')
            : await call(tool, input as Json, {
                ...(key !== undefined && { key }),
                ...(signal && { signal }),
              });
        } catch (error) {
          // What went wrong can quote text that the agent must not see.
          result =
            error instanceof ToolRefusalError
              ? error.refusal
              : refuse(
                  signal?.aborted ? 'aborted' : 'invalid',
                  `"${name}" failed.`
                );
        }
        point(tool, result);
        trace({
          ms: performance.now() - from,
          ...(result.ok
            ? {
                status: 'done',
                ...('changeId' in result &&
                  result.changeId !== null && { changeId: result.changeId }),
                ...('blocks' in result && {
                  blockIds: result.blocks.map((block) => block.id),
                }),
              }
            : { code: result.code, status: 'refused' }),
        });
        return result;
      };
      if (same) {
        // The first one still writes. This one then finds what it wrote.
        return same.then(start, start);
      }
      // Writes go one after the other, in the order in which the model asked for them.
      const result = effect === 'read' ? start() : last.then(start);
      if (effect !== 'read') last = result;
      if (id !== null) {
        running.set(id, result);
        void result.finally(() => running.delete(id));
      }
      return result;
    },
    get tools() {
      return [...toolsNow(canOnlyRead()).values()].map(
        ({ description, effect, input, name }): AITool => ({
          description,
          effect,
          input,
          name,
        })
      );
    },
    withdraw: (id) => withdraw(owner, id),
  };
  parts.set(ai, [editor, options]);
  return ai;
}
