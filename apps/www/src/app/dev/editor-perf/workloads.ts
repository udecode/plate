export { getEditorPerfWorkloadPlugins } from './_workloads/plugins';
export {
  cloneValue,
  getEditorPerfWorkloadValue,
} from './_workloads/value-builders';

export type EditorPerfWorkloadId =
  | 'huge-mixed-block'
  | 'huge-paragraph'
  | 'huge-heading'
  | 'huge-blockquote'
  | 'huge-bold'
  | 'huge-code'
  | 'huge-highlight'
  | 'huge-hr'
  | 'huge-italic'
  | 'huge-kbd'
  | 'huge-script'
  | 'huge-strikethrough'
  | 'huge-underline'
  | 'huge-dense-text'
  | 'huge-dense-inline-props'
  | 'huge-paragraph-fallback';

export type ScenarioWorkloadId = Exclude<EditorPerfWorkloadId, 'huge-bold'>;

export type EditorPerfScenarioId =
  | 'upstream-slate'
  | 'slate'
  | 'plate-core'
  | 'plate-basic'
  | 'plate-basic-aligned'
  | 'plate-code-only';

type WorkloadDefinition = {
  description: string;
  id: EditorPerfWorkloadId;
  label: string;
  scenarioSelectable: boolean;
};

const EDITOR_PERF_WORKLOADS: WorkloadDefinition[] = [
  {
    description:
      'The original huge document mix: headings every hundred blocks, paragraphs everywhere else.',
    id: 'huge-mixed-block',
    label: 'Huge mixed block',
    scenarioSelectable: true,
  },
  {
    description: 'Huge paragraph-only document.',
    id: 'huge-paragraph',
    label: 'Huge paragraph',
    scenarioSelectable: true,
  },
  {
    description: 'Huge heading-only document.',
    id: 'huge-heading',
    label: 'Huge heading',
    scenarioSelectable: true,
  },
  {
    description:
      'Huge blockquote-only document. This hits the unknown-element fallback path without extra plugins.',
    id: 'huge-blockquote',
    label: 'Huge blockquote',
    scenarioSelectable: true,
  },
  {
    description:
      'Huge dense-text document with many text leaves per paragraph but no extra plugins.',
    id: 'huge-dense-text',
    label: 'Huge dense text',
    scenarioSelectable: true,
  },
  {
    description:
      'Huge dense-inline-props document with many leaf props but no extra plugins.',
    id: 'huge-dense-inline-props',
    label: 'Huge dense inline props',
    scenarioSelectable: true,
  },
  {
    description:
      'Huge paragraph document rewritten to an unmapped type. This isolates the fallback element branch.',
    id: 'huge-paragraph-fallback',
    label: 'Huge paragraph fallback',
    scenarioSelectable: true,
  },
  {
    description:
      'Huge bold-only document for mark-side lanes with BoldPlugin or the full basic-mark plugin set.',
    id: 'huge-bold',
    label: 'Huge bold',
    scenarioSelectable: false,
  },
  {
    description:
      'Huge highlight-only document for mark-side lanes with HighlightPlugin.',
    id: 'huge-highlight',
    label: 'Huge highlight',
    scenarioSelectable: false,
  },
  {
    description: 'Huge code-only document for leaf-side lanes with CodePlugin.',
    id: 'huge-code',
    label: 'Huge code',
    scenarioSelectable: true,
  },
  {
    description:
      'Huge horizontal-rule-only document for structural control lanes with HorizontalRulePlugin.',
    id: 'huge-hr',
    label: 'Huge hr',
    scenarioSelectable: false,
  },
  {
    description: 'Huge kbd-only document for leaf-side lanes with KbdPlugin.',
    id: 'huge-kbd',
    label: 'Huge kbd',
    scenarioSelectable: false,
  },
  {
    description:
      'Huge italic-only document for mark-side lanes with ItalicPlugin.',
    id: 'huge-italic',
    label: 'Huge italic',
    scenarioSelectable: false,
  },
  {
    description:
      'Huge strikethrough-only document for mark-side lanes with StrikethroughPlugin.',
    id: 'huge-strikethrough',
    label: 'Huge strikethrough',
    scenarioSelectable: false,
  },
  {
    description:
      'Huge script-mark document for mark-side lanes with ScriptPlugin.',
    id: 'huge-script',
    label: 'Huge script',
    scenarioSelectable: false,
  },
  {
    description:
      'Huge underline-only document for mark-side lanes with UnderlinePlugin.',
    id: 'huge-underline',
    label: 'Huge underline',
    scenarioSelectable: false,
  },
];

export const SCENARIO_WORKLOADS = EDITOR_PERF_WORKLOADS.filter(
  (workload) => workload.scenarioSelectable
) as Array<{
  description: string;
  id: ScenarioWorkloadId;
  label: string;
  scenarioSelectable: true;
}>;
