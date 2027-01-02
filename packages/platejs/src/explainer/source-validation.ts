import {
  type ValidateDiagramSourceResult,
  validateExplainerDiagramSource as validateDiagramSource,
} from '../live-block/source-validation';
import { sanitizeExplainerSvg } from './svg';

export {
  FORBIDDEN_KEYS,
  interpolateExplainerLatex,
  isDiagramCodeBlockLanguage,
  MAX_EXPLAINER_BINDINGS,
  MAX_EXPLAINER_DIAGRAM_BYTES,
  MAX_EXPLAINER_DIAGRAM_LINES,
  MAX_EXPLAINER_LATEX_LENGTH,
  MAX_EXPLAINER_SENSITIVITY_AXIS,
  MAX_EXPLAINER_SENSITIVITY_CELLS,
  splitMermaidStatements,
  type ValidateDiagramSourceResult,
  type ValidateExplainerLatexResult,
} from '../live-block/source-validation';

export const checkExplainerSvg = (
  source: string
): ValidateDiagramSourceResult => {
  const result = sanitizeExplainerSvg(source);
  return result.ok ? { ok: true } : result;
};

/**
 * Validate diagram source (Mermaid of any grammar, or raw SVG) against script
 * sinks, Mermaid directives (`%%{init:...}%%`), statement-level `click`
 * directives, unsafe URIs, and embedded HTML tags without breaking legitimate
 * node labels such as `A[Click here]` or non-flowchart grammars (`sequenceDiagram`).
 */
export const validateExplainerDiagramSource = (
  source: unknown,
  kind: 'auto' | 'mermaid' | 'svg' = 'auto'
): ValidateDiagramSourceResult =>
  validateDiagramSource(source, kind, checkExplainerSvg);
