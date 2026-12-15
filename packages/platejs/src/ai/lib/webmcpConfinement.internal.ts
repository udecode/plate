import type {
  EditorAgent,
  EditorAgentExecuteOptions,
  EditorToolDefinition,
  EditorToolResult,
} from './editorAgentTypes.internal';

export type ConfinedSuggestBinding = Readonly<{
  executeSuggest: (
    name: string,
    input: Readonly<Record<string, unknown>>,
    options?: EditorAgentExecuteOptions
  ) => Promise<EditorToolResult>;
  tools: readonly EditorToolDefinition[];
}>;

const CONFINED_SUGGEST_BINDINGS = new WeakMap<
  EditorAgent,
  ConfinedSuggestBinding
>();

export const bindConfinedSuggestAgent = (
  agent: EditorAgent,
  binding: ConfinedSuggestBinding
): void => {
  CONFINED_SUGGEST_BINDINGS.set(agent, binding);
};

export const readConfinedSuggestAgent = (
  agent: EditorAgent
): ConfinedSuggestBinding | null =>
  CONFINED_SUGGEST_BINDINGS.get(agent) ?? null;
