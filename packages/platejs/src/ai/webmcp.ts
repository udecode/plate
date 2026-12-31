import type { Json, JsonSchema } from '../core';
import { suggestOnly } from './agent';
import { isRecord, refuse } from './content';
import type { AITool, AIToolCall, AIToolResult, EditorAI } from './types';

/** A tool as `window.toolManager` takes it. */
export interface WebTool {
  readonly name: string;
  readonly signal: AbortSignal;
  readonly naturalLanguageProperties: Readonly<{
    description: string;
    inputSchema: JsonSchema;
    outputSchema: JsonSchema;
    annotations: Readonly<{
      effectHint: 'modifies' | 'none';
      outputTrustHint: 'untrusted';
      audienceHint: 'user';
    }>;
  }>;
  execute(
    input: Json,
    options?: Readonly<{ signal?: AbortSignal }>
  ): Promise<AIToolResult>;
}
/** Browser tool registry compatible with navigator or window tool registration. */
export interface WebToolManager {
  registerTool(tool: WebTool): Promise<void> | void;
}
/** Options for exposing editor AI tools through a browser tool manager or MCP handler. */
export type RegisterEditorToolsOptions = Readonly<{
  /** Asked before each call. Another page or an extension can be what calls. */
  allow(
    call: AIToolCall,
    context: Readonly<{ signal?: AbortSignal }>
  ): Promise<boolean> | boolean;
  /** Goes before the name of each tool, to tell the editors of a page apart. */
  prefix?: string;
  /** Where the browser takes tools. Without it, only `handle` offers them. */
  toolManager?: WebToolManager | null;
  onError?(error: unknown): void;
}>;

interface McpRequest {
  readonly jsonrpc: '2.0';
  readonly id: number | string;
  readonly method: string;
  readonly params?: Readonly<Record<string, Json>>;
}
type McpResponse = Readonly<{ jsonrpc: '2.0'; id: number | string }> &
  Readonly<
    { result: Json } | { error: Readonly<{ code: number; message: string }> }
  >;
/** Takes the tools away. `handle` answers MCP requests about the same tools, for a server that passes them on. */
export type EditorToolsRegistration = (() => void) &
  Readonly<{
    handle(
      request: McpRequest,
      options?: Readonly<{ signal?: AbortSignal }>
    ): Promise<McpResponse>;
  }>;

const VERSION = '2026-07-28';
const META = 'io.modelcontextprotocol/';
/** A result without pictures, which are too long for the text of a tool. */
const withoutImages = (value: Json): Json =>
  Array.isArray(value)
    ? value.map(withoutImages)
    : isRecord(value)
      ? Object.fromEntries(
          Object.entries(value).flatMap(([key, each]) =>
            typeof each === 'string' && each.startsWith('data:image/')
              ? []
              : [[key, withoutImages(each)]]
          )
        )
      : value;
const anyOf = (signals: ReadonlyArray<AbortSignal | undefined>): AbortSignal =>
  AbortSignal.any(signals.filter((signal) => signal !== undefined));

/**
 * Offers the tools of an agent to the browser and to MCP. What comes in this way can only suggest, whatever the agent
 * may do on its own.
 */
export function registerEditorTools(
  ai: EditorAI,
  { allow, onError, prefix, toolManager }: RegisterEditorToolsOptions
): EditorToolsRegistration {
  if (typeof allow !== 'function') {
    throw new TypeError('registerEditorTools needs allow.');
  }
  const agent = suggestOnly(ai);
  if (!agent) {
    throw new TypeError(
      'registerEditorTools takes an agent of createEditorAI.'
    );
  }
  const open = new AbortController();
  const nameOf = (name: string) => (prefix ? `${prefix}_${name}` : name);

  const run = async (
    { effect, name }: AITool,
    input: Json,
    signal: AbortSignal
  ): Promise<AIToolResult> => {
    try {
      const isAllowed =
        !signal.aborted && (await allow({ effect, input, name }, { signal }));
      if (signal.aborted) return refuse('aborted', 'The call was stopped.');
      return isAllowed
        ? (withoutImages(
            await agent.run(name, input, { signal })
          ) as unknown as AIToolResult)
        : refuse('denied', `The call of "${name}" was not allowed.`);
    } catch (error) {
      onError?.(error);
      return refuse('invalid', `"${name}" failed.`);
    }
  };

  const fail = (error: unknown): void => {
    if (open.signal.aborted) return;
    open.abort();
    onError?.(error);
  };
  for (const tool of toolManager ? agent.tools : []) {
    if (open.signal.aborted) break;
    try {
      const done = toolManager?.registerTool({
        execute: (input, { signal } = {}) =>
          run(tool, input, anyOf([open.signal, signal])),
        name: nameOf(tool.name),
        naturalLanguageProperties: {
          annotations: {
            audienceHint: 'user',
            effectHint: tool.effect === 'read' ? 'none' : 'modifies',
            outputTrustHint: 'untrusted',
          },
          description: tool.description,
          inputSchema: tool.input,
          outputSchema: { type: 'object' },
        },
        signal: open.signal,
      });
      done?.catch(fail);
    } catch (error) {
      fail(error);
    }
  }

  const handle: EditorToolsRegistration['handle'] = async (
    { id, method, params = {} },
    { signal } = {}
  ) => {
    const reply = { id, jsonrpc: '2.0' } as const;
    const error = (code: number, message: string) => ({
      ...reply,
      error: { code, message },
    });
    const { _meta: meta } = params;
    if (
      !isRecord(meta) ||
      meta[`${META}protocolVersion`] !== VERSION ||
      !isRecord(meta[`${META}clientInfo`]) ||
      !isRecord(meta[`${META}clientCapabilities`])
    ) {
      return error(-32_602, `This speaks MCP ${VERSION}.`);
    }
    if (method === 'tools/list') {
      const tools = agent.tools.map(({ description, effect, input, name }) => ({
        annotations: { openWorldHint: false, readOnlyHint: effect === 'read' },
        description,
        inputSchema: input,
        name: nameOf(name),
      }));
      return { ...reply, result: { resultType: 'complete', tools } };
    }
    if (method !== 'tools/call') {
      return error(-32_601, 'There is no such method.');
    }
    const tool = agent.tools.find(({ name }) => nameOf(name) === params.name);
    if (!tool) return error(-32_602, 'There is no such tool.');
    const result = (await run(
      tool,
      params.arguments ?? {},
      anyOf([open.signal, signal])
    )) as unknown as Readonly<Record<string, Json>>;
    return {
      ...reply,
      result: {
        content: [{ text: JSON.stringify(result), type: 'text' }],
        isError: result.ok !== true,
        resultType: 'complete',
        structuredContent: result,
      },
    };
  };
  return Object.assign(() => open.abort(), { handle });
}
