import type { Program } from '../../core/types';

/**
 * What the documents of a program can hold, as text. A room keeps it next to its document: once the plugins are others,
 * nothing else can still read the edits that were made with the old ones.
 */
export const describeSchema = ({
  schema: { id, marks, nodes, roots, rules },
}: Program): string => JSON.stringify({ id, marks, nodes, roots, rules });

/** A program that reads what was written with a described schema. It lets nobody edit. */
export function programFor(description: string): Program {
  const schema = JSON.parse(description) as Program['schema'];
  return {
    schema: {
      ...schema,
      rules: schema.rules.map((rule) => ({ ...rule, check: () => [] })),
      validate: () => [],
    },
    fields() {},
    before() {},
    admit: () => 'read-only',
    after() {},
  };
}
