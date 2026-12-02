import { definePlugin, property, schema, target } from 'platejs';

import {
  type TemplateClauseRule,
  isTemplateClauseRule,
} from './template-compiler';

export const TEMPLATE_RULE_KEY = 'templateRule' as const;

const HTML_TEMPLATE_RULE_ATTR = 'data-editor-html-template-rule';

/**
 * Server-safe copied plugin declaring the `templateRule` block property
 * (`if` / `elseIf` / `else` conditional clauses and `repeat` rows/sections)
 * on non-inline blocks (excluding `tableCell`, `tableHeaderCell`, and `summary`).
 *
 * `compileTemplate` strips `templateRule` from all surviving nodes so compiled
 * documents are plain Plate JSON accepted by `applyFieldValues`, `EditorStatic`,
 * and `exportDocx`.
 */
export const BaseTemplateRulePlugin = definePlugin(TEMPLATE_RULE_KEY, {
  schema: ({ targetElementTypes }) => {
    const ruleTarget =
      targetElementTypes.length > 0
        ? target.and(
            target.not(target.group('inline')),
            target.not(target.types(targetElementTypes))
          )
        : target.not(target.group('inline'));

    return {
      properties: {
        templateRule: schema.elementProperty(
          property.json({
            validate: (value): value is TemplateClauseRule =>
              isTemplateClauseRule(value),
            validationVersion: 1,
          }),
          {
            copy: 'preserve',
            split: 'drop',
            target: ruleTarget,
            typeChange: 'preserve-if-allowed',
          }
        ),
      },
    };
  },
  targetPlugins: ['detailsSummary', 'tableCell', 'tableHeaderCell'],
  formats: ({ defineFormats }) =>
    defineFormats({
      docx: {
        dropped:
          'Template clause rules are compiled before Word export and are not written to .docx files.',
      },
      html: {
        decode: ({ element, preserve }) => {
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
        encode: ({ value }) =>
          isTemplateClauseRule(value)
            ? {
                attributes: {
                  [HTML_TEMPLATE_RULE_ATTR]: JSON.stringify(value),
                },
              }
            : null,
        match: [{ attributes: { [HTML_TEMPLATE_RULE_ATTR]: true } }],
      },
    }),
});
