import { BaseLockPlugin } from 'platejs/lock';

import { BaseFieldKit } from './field-static';
import { BaseTemplateRulePlugin } from './template-plugin';

/**
 * Server-safe static kit combining `BaseTemplateRulePlugin`, `BaseFieldKit`,
 * and `BaseLockPlugin` for rendering templates or compiled agreements with
 * `EditorStatic` and `renderStaticHtml`.
 */
export const BaseTemplateKit = [
  ...BaseFieldKit,
  BaseLockPlugin,
  BaseTemplateRulePlugin,
];
