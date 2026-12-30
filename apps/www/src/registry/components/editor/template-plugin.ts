import { definePlugin, docxRule, htmlRule, schemaContribution } from 'platejs';
import {
  type TemplateClauseRule,
  isTemplateClauseRule,
} from 'platejs/labs/template';
import { LockPlugin } from 'platejs/lock';

import { BaseFieldKit } from './field-shell';

export const TEMPLATE_RULE_KEY = 'templateRule' as const;

const HTML_TEMPLATE_RULE_ATTR = 'data-editor-html-template-rule';

/**
 * Server-safe copied plugin declaring the `templateRule` block property
 * (`if` / `elseIf` / `else` conditional clauses and `repeat` rows/sections)
 * on non-inline blocks (skipping `summary`, `tableCell`, and `tableHeaderCell`
 * in editor injection and compilation).
 *
 * `compileTemplate` strips `templateRule` from all surviving nodes so compiled
 * documents are plain Plate JSON accepted by `applyFieldValues`, `EditorStatic`,
 * and `exportDocx`.
 */
export const BaseTemplateRulePlugin = definePlugin({
  key: TEMPLATE_RULE_KEY,
  build: () => [
    schemaContribution(
      {
        properties: {
          templateRule: {
            exclude: ['summary', 'tableCell', 'tableHeaderCell'],
            kind: 'json',
            validate: (value: unknown): value is TemplateClauseRule =>
              isTemplateClauseRule(value),
          },
        },
      },
      TEMPLATE_RULE_KEY
    ),
    docxRule(TEMPLATE_RULE_KEY, {
      dropped:
        'Template clause rules are compiled before Word export and are not written to .docx files.',
    }),
    htmlRule(TEMPLATE_RULE_KEY, {
      decode: ({
        element,
        preserve,
      }: Readonly<{
        element: Readonly<{ getAttribute: (name: string) => string | null }>;
        preserve: (...attrs: string[]) => void;
      }>) => {
        const raw = element.getAttribute(HTML_TEMPLATE_RULE_ATTR);
        if (!raw) return undefined;
        try {
          const parsed: unknown = JSON.parse(raw);
          if (!isTemplateClauseRule(parsed)) return undefined;
          preserve(HTML_TEMPLATE_RULE_ATTR);
          return parsed;
        } catch {
          return undefined;
        }
      },
      encode: ({ value }: Readonly<{ value: unknown }>) =>
        isTemplateClauseRule(value)
          ? {
              attributes: {
                [HTML_TEMPLATE_RULE_ATTR]: JSON.stringify(value),
              },
            }
          : null,
      match: [{ attributes: { [HTML_TEMPLATE_RULE_ATTR]: true } }],
    }),
  ],
});

/**
 * Server-safe static kit combining `BaseTemplateRulePlugin`, `BaseFieldKit`,
 * and `LockPlugin` for rendering templates or compiled agreements with
 * `EditorStatic` and `renderStaticHtml`.
 */
export const BaseTemplateKit = [
  ...BaseFieldKit,
  LockPlugin,
  BaseTemplateRulePlugin,
];
