import {
  BaseParagraphPlugin,
  type CodecEntry,
  definePlugin,
  docxRule,
  htmlRule,
  markdownRule,
  property,
  schemaContribution,
} from 'platejs';

export const CLAUSE_TYPE = 'clause' as const;

/**
 * Server-safe container element plugin for versioned legal playbook clauses.
 *
 * Stores only opaque identifiers (`clauseId`, `clauseVersion`,
 * `clauseOccurrenceId`) on the document node — never internal negotiation
 * strategy (`tier` or `rationale`). Wrapping multi-block clauses inside one
 * `clause` container lets `BaseLockPlugin` protect all children and block
 * interloper sibling inserts with a single `locked: true` flag while keeping
 * inline `BaseFieldPlugin` fields fillable.
 */
export const BaseClausePlugin = definePlugin({
  key: CLAUSE_TYPE,
  requires: [BaseParagraphPlugin],
  build: () => [
    schemaContribution(
      ({
        plugins,
      }: {
        readonly plugins: {
          readonly blockContent: (opts: unknown) => unknown;
        };
      }) => ({
        element: {
          content: plugins.blockContent({
            default: BaseParagraphPlugin,
            min: 1,
          }),
          properties: {
            clauseId: property.string(),
            clauseOccurrenceId: property.string(),
            clauseVersion: property.string(),
          },
        },
      }),
      CLAUSE_TYPE
    ),
    docxRule(CLAUSE_TYPE, {
      encode: ({
        encodeBlocks,
        node,
        report,
      }: Readonly<{
        encodeBlocks: () => unknown;
        node: Readonly<Record<string, unknown>>;
        report: (diagnostic: Readonly<Record<string, unknown>>) => void;
      }>) => {
        if (node.clauseId || node.clauseVersion || node.clauseOccurrenceId) {
          report({
            action: 'dropped',
            code: 'lossy-content',
            feature: 'clause.metadata',
            impact: 'lossy',
            message:
              'Clause playbook metadata is omitted in Word export; use a detached clause manifest or stripped-DOCX re-anchoring on return.',
          });
        }

        return {
          children: encodeBlocks(),
          kind: 'group' as const,
        };
      },
    } as unknown as CodecEntry),
    htmlRule(CLAUSE_TYPE, {
      decode: ({
        element,
        preserve,
      }: Readonly<{
        element: Readonly<{ getAttribute: (name: string) => string | null }>;
        preserve: (...attrs: string[]) => void;
      }>) => {
        preserve(
          'data-editor-html-clause',
          'data-editor-html-clause-id',
          'data-editor-html-clause-version',
          'data-editor-html-clause-occurrence'
        );

        const clauseId = element.getAttribute('data-editor-html-clause-id');
        const clauseVersion = element.getAttribute(
          'data-editor-html-clause-version'
        );
        const clauseOccurrenceId = element.getAttribute(
          'data-editor-html-clause-occurrence'
        );

        return {
          ...(clauseId ? { clauseId } : {}),
          ...(clauseOccurrenceId ? { clauseOccurrenceId } : {}),
          ...(clauseVersion ? { clauseVersion } : {}),
        };
      },
      encode: ({
        content,
        node,
        preserve,
      }: Readonly<{
        content: unknown;
        node: Readonly<Record<string, unknown>>;
        preserve: (...keys: string[]) => void;
      }>) => {
        preserve('clauseId', 'clauseOccurrenceId', 'clauseVersion');

        return {
          attributes: {
            'data-editor-html-clause': 'true',
            'data-editor-html-clause-id': node.clauseId,
            'data-editor-html-clause-occurrence': node.clauseOccurrenceId,
            'data-editor-html-clause-version': node.clauseVersion,
          },
          children: content,
          tag: 'section',
        };
      },
      match: [
        { attributes: { 'data-editor-html-clause': true }, tag: 'section' },
      ],
      priority: 24,
    } as unknown as CodecEntry),
    markdownRule(CLAUSE_TYPE, {
      encode: ({
        encodeFlow,
        node,
      }: Readonly<{
        encodeFlow: (children: unknown) => unknown;
        node: Readonly<{ children?: unknown }>;
      }>) => encodeFlow(node.children),
      priority: 0,
    } as unknown as CodecEntry),
  ],
});
