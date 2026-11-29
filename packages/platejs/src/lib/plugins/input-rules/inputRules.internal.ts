import type { AnyBasePlugin, PluginReference } from '../../plugin';
import type {
  InputRuleEditor,
  InsertBreakInputRule,
  InsertDataFollowUpInputRule,
  InsertDataInputRule,
  InsertTextInputRule,
  InsertTextInputRuleReadContext,
  MarkInputRuleConfig,
} from './types';

export const SPACE_TRIGGERS = [' ', '\u00A0'] as const;

export const NON_WHITESPACE = /\S/;

export const MARK_INPUT_RULE_META = Symbol('markInputRuleMeta');

export type MarkInputRuleMeta = Readonly<{
  mark?: PluginReference | string;
  marks?: ReadonlyArray<PluginReference | string>;
  start: string;
  trim?: MarkInputRuleConfig['trim'];
  trigger: string;
}>;

export const readMarkInputRuleMeta = (
  rule: object
): MarkInputRuleMeta | undefined =>
  Reflect.get(rule, MARK_INPUT_RULE_META) as MarkInputRuleMeta | undefined;

export const resolveMarkKeys = (
  editor: InputRuleEditor,
  config: Pick<MarkInputRuleConfig, 'mark' | 'marks'>,
  plugin: InsertTextInputRuleReadContext['plugin']
): string[] | undefined => {
  const marks = config.marks ? [...config.marks] : [config.mark ?? plugin];

  if (marks.length === 0) return undefined;

  const markKeys: string[] = [];

  for (const mark of marks) {
    const portal = editor.plugin(mark);

    if (!portal.installed) return undefined;

    const { schema } = portal;

    if (!schema || !('key' in schema)) return undefined;

    markKeys.push(schema.key);
  }

  return markKeys;
};

type StoredInputRule =
  | InsertBreakInputRule<any, any>
  | InsertDataInputRule<any, any>
  | InsertDataFollowUpInputRule<any, any>
  | InsertTextInputRule<any, any>;

export type ResolvedInputRule = StoredInputRule & {
  id: string;
  markMeta?: MarkInputRuleMeta;
  plugin: AnyBasePlugin;
  priority: number;
  ruleIndex: number;
  pluginIndex: number;
};

type DeepReadonly<T> = T extends AnyBasePlugin | PluginReference
  ? T
  : T extends (...args: any[]) => unknown
    ? T
    : T extends ReadonlyArray<infer TItem>
      ? ReadonlyArray<DeepReadonly<TItem>>
      : T extends object
        ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
        : T;

type ReadonlyResolvedInputRule = DeepReadonly<ResolvedInputRule>;

export type ResolvedInputRulesMeta = Readonly<{
  insertBreak: ReadonlyArray<
    Extract<ReadonlyResolvedInputRule, { target: 'insertBreak' }>
  >;
  insertData: ReadonlyArray<
    Extract<ReadonlyResolvedInputRule, { target: 'insertData' }>
  >;
  insertText: Readonly<{
    all: ReadonlyArray<
      Extract<ReadonlyResolvedInputRule, { target: 'insertText' }>
    >;
    byTrigger: Readonly<
      Record<
        string,
        ReadonlyArray<
          Extract<ReadonlyResolvedInputRule, { target: 'insertText' }>
        >
      >
    >;
  }>;
  plugins: Readonly<
    Record<
      string,
      Readonly<{
        rules: readonly ReadonlyResolvedInputRule[];
      }>
    >
  >;
}>;
