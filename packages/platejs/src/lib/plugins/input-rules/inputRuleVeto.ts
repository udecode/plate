import { definePluginPoint } from '../../../facade';

/**
 * An element type or mark key inside which input rules stay inactive,
 * such as a code block or inline code mark whose text must stay as typed.
 */
export type InputRuleVeto =
  | Readonly<{ element: string }>
  | Readonly<{ mark: string }>;

/**
 * Contribute an element type or mark key inside which no input rule runs,
 * such as a code block or inline code mark whose text must stay as typed.
 */
export const inputRuleVeto =
  definePluginPoint<InputRuleVeto>('input-rules.veto');
