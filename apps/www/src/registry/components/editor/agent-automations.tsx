'use client';

import { cn } from 'cn';
import {
  CalendarIcon,
  ChevronDownIcon,
  GitBranchIcon,
  Link2Icon,
  ListTodoIcon,
  MessageSquareIcon,
  PlayIcon,
  ShieldCheckIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import { type Descendant, type Editor, createEditorView } from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { useEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import {
  type AgentConnectorManifest,
  type AgentSkillSpec,
  type AutomationExecutionMode,
  type ConnectorAdapterKind,
  type OrgAutomationManagedPolicy,
  type ParsedAutomationCron,
  type ScheduledAgentTaskSpec,
  type ToolGovernanceDecision,
  type ToolGovernanceEvaluation,
  AUTOMATION_CRON_PRESETS,
  classifyServerToolRisk,
  compileSkillToPromptSkill,
  computeNextAutomationRunMs,
  computeToolArgumentDiff,
  detectSecretsInToolArguments,
  detectSkillInstructionDrift,
  evaluateToolGovernance,
  parseAutomationCron,
  planAutomationTaskFire,
  validateSkillSpec,
} from '@/registry/lib/agent-automation-engine';

import {
  AUTOMATION_RULE_LABELS,
  AutomationRiskPill,
  OrgPolicyLockBadge,
  describeAutomationCron,
  formatAutomationUtc,
  shortAutomationDigest,
} from './agent-automations-static';

export const AGENT_AUTOMATION_AUTHOR_ID = 'automation:scheduled-task';

export type ToolApprovalChoice = 'always-ask' | 'approve-once' | 'deny';

/** A tool call that a scheduled run paused on, waiting for a human. */
export type ToolApprovalRequest = Readonly<{
  approvalId: string;
  args: Readonly<Record<string, unknown>>;
  baselineArgs?: Readonly<Record<string, unknown>> | null;
  connector?: AgentConnectorManifest | null;
  evaluation: ToolGovernanceEvaluation;
  requestedAtMs: number;
  status: 'approved' | 'denied' | 'pending';
  taskId?: string;
  taskName?: string;
  toolName: string;
}>;

export type AgentToolCall = Readonly<{
  args: Readonly<Record<string, unknown>>;
  baselineArgs?: Readonly<Record<string, unknown>> | null;
  connectorId?: string;
  toolName: string;
}>;

/** What a run wants to do: blocks to propose and connector tool calls. */
export type AgentTaskRunDraft = Readonly<{
  blocks: readonly Descendant[];
  toolCalls: readonly AgentToolCall[];
}>;

/** Stands in for your model call. Receives the pinned skill and the task. */
export type AgentTaskRunProducer = (
  input: Readonly<{ skill: AgentSkillSpec; task: ScheduledAgentTaskSpec }>
) => AgentTaskRunDraft | Promise<AgentTaskRunDraft>;

export type AgentAutomationRunResult = Readonly<{
  approvals: readonly ToolApprovalRequest[];
  changeId: string | null;
  detail: string;
  status: 'blocked' | 'completed' | 'paused_for_approval';
  taskId: string;
}>;

export type AgentAutomationGovernance = Readonly<{
  connectors: readonly AgentConnectorManifest[];
  orgPolicy: OrgAutomationManagedPolicy;
  toolOverrides: Readonly<Record<string, ToolGovernanceDecision>>;
}>;

const RULE_RANK: Readonly<Record<ToolGovernanceDecision, number>> = {
  'always-ask': 1,
  auto: 0,
  deny: 2,
};

const RULES: readonly ToolGovernanceDecision[] = ['auto', 'always-ask', 'deny'];

const LABEL_CLASS = 'text-xs font-medium';

function renderConnectorIcon(
  kind: ConnectorAdapterKind,
  className: string
): React.ReactNode {
  switch (kind) {
    case 'github': {
      return <GitBranchIcon aria-hidden className={className} />;
    }
    case 'mcp-http': {
      return <Link2Icon aria-hidden className={className} />;
    }
    case 'slack': {
      return <MessageSquareIcon aria-hidden className={className} />;
    }
    default: {
      return null;
    }
  }
}

/** Keeps the stricter rule per key, so one layer never loosens another. */
function mergeStricter(
  ...layers: ReadonlyArray<
    Readonly<Record<string, ToolGovernanceDecision>> | undefined
  >
): Record<string, ToolGovernanceDecision> {
  const merged: Record<string, ToolGovernanceDecision> = {};
  for (const layer of layers) {
    for (const [key, rule] of Object.entries(layer ?? {})) {
      const current = merged[key];
      if (!current || RULE_RANK[rule] > RULE_RANK[current]) merged[key] = rule;
    }
  }
  return merged;
}

const isOrgLocked = (evaluation: ToolGovernanceEvaluation) =>
  evaluation.nonLooseningClamped ||
  evaluation.enforcedBy === 'org-managed-policy' ||
  evaluation.enforcedBy === 'risk-floor';

/**
 * Fires one scheduled task: rechecks skill drift, connector pins, scopes and
 * Org Managed Policy, writes the draft into the document as one tracked
 * `AuthoredPlugin` suggestion, and returns the tool calls that must pause for
 * a human. The browser cannot verify ACLs or credentials, so the Pro Worker
 * repeats every check at fire time.
 */
export async function runScheduledAgentTask(
  editor: Editor,
  {
    governance,
    produce,
    skill,
    task,
  }: Readonly<{
    governance: AgentAutomationGovernance;
    produce: AgentTaskRunProducer;
    skill: AgentSkillSpec | null;
    task: ScheduledAgentTaskSpec;
  }>
): Promise<AgentAutomationRunResult> {
  const { connectors, orgPolicy, toolOverrides } = governance;
  const blocked = (detail: string): AgentAutomationRunResult => ({
    approvals: [],
    changeId: null,
    detail,
    status: 'blocked',
    taskId: task.id,
  });
  if (!editor.plugin(AuthoredPlugin).installed) {
    return blocked('Add SuggestionKit so runs land as tracked suggestions.');
  }
  const connectorsById = Object.fromEntries(
    connectors.map((connector) => [connector.connectorId, connector])
  );
  const fire = planAutomationTaskFire({
    connectorsById,
    creatorActive: true,
    creatorCanWriteTarget: true,
    creatorRole: 'editor',
    orgPolicy,
    skill,
    task,
  });
  if (!fire.ok) return blocked(fire.detail);
  if (!skill) return blocked(`Skill "${task.skillId}" is missing.`);

  const draft = await produce({ skill, task });
  const taskOverrides = mergeStricter(task.approvalOverrides, toolOverrides);
  const evaluate = (toolName: string, connector?: AgentConnectorManifest) =>
    evaluateToolGovernance({
      connector,
      orgPolicy,
      skill,
      taskMode: fire.effectiveExecutionMode,
      taskOverrides,
      toolName,
      unattended: true,
    });

  // The tracked suggestion is the review gate for the document itself, so
  // only a deny stops the write.
  let changeId: string | null = null;
  const write = evaluate('artifact.propose_diff');
  if (write.decision !== 'deny' && draft.blocks.length > 0) {
    const id = `automation:${task.id}:${crypto.randomUUID()}`;
    const at = editor.read.value().children.length;
    createEditorView(editor, { authorId: AGENT_AUTOMATION_AUTHOR_ID }).update(
      (tx) => {
        tx.history.newBatch();
        tx.plugin(AuthoredPlugin).propose({
          changeId: id,
          data: {
            kind: 'agent-automation',
            skill: skill.name,
            taskId: task.id,
          },
        });
        tx.nodes.insert([...draft.blocks], { at: [at] });
      }
    );
    changeId = id;
  }

  const approvals: ToolApprovalRequest[] = [];
  const denied: string[] = [];
  for (const call of draft.toolCalls) {
    const connector = call.connectorId
      ? connectorsById[call.connectorId]
      : undefined;
    const evaluation = evaluate(call.toolName, connector);
    if (evaluation.decision === 'deny') denied.push(call.toolName);
    if (evaluation.decision !== 'pause-for-approval') continue;
    approvals.push({
      approvalId: crypto.randomUUID(),
      args: call.args,
      baselineArgs: call.baselineArgs,
      connector,
      evaluation,
      requestedAtMs: Date.now(),
      status: 'pending',
      taskId: task.id,
      taskName: task.name,
      toolName: call.toolName,
    });
  }

  const parts = [
    changeId
      ? `${task.name} drafted a tracked suggestion.`
      : `${task.name} wrote nothing (${write.reason})`,
    approvals.length > 0 &&
      `Paused for approval: ${approvals.map((a) => a.toolName).join(', ')}.`,
    denied.length > 0 && `Denied: ${denied.join(', ')}.`,
  ].filter(Boolean);

  return {
    approvals,
    changeId,
    detail: parts.join(' '),
    status: approvals.length > 0 ? 'paused_for_approval' : 'completed',
    taskId: task.id,
  };
}

/** Records a human decision on one pending approval. */
export function applyToolApprovalChoice(
  approvals: readonly ToolApprovalRequest[],
  request: ToolApprovalRequest,
  choice: ToolApprovalChoice
): ToolApprovalRequest[] {
  return approvals.map((item) =>
    item.approvalId === request.approvalId
      ? { ...item, status: choice === 'deny' ? 'denied' : 'approved' }
      : item
  );
}

/**
 * Holds one list of the automations surface. With `onChange` the host owns the
 * value. Updates build on the newest value, because a host can re-render after
 * the next edit already fired.
 */
function useAutomationValue<T>(
  valueProp: T,
  onChange: ((value: T) => void) | undefined
) {
  const [uncontrolled, setUncontrolled] = React.useState(valueProp);
  const value = onChange ? valueProp : uncontrolled;
  const valueRef = React.useRef(value);

  React.useLayoutEffect(() => {
    valueRef.current = value;
  }, [value]);

  const update = (compute: (current: T) => T) => {
    const next = compute(valueRef.current);

    valueRef.current = next;
    if (onChange) onChange(next);
    else setUncontrolled(next);
  };

  return [value, update] as const;
}

const NO_TOOL_OVERRIDES: Readonly<Record<string, ToolGovernanceDecision>> = {};

/**
 * State for one automations surface: skills, tasks, per-tool rules, and the
 * approval inbox. `run` fires a task against `editor`; `recordRun` takes
 * results from `ScheduledTasksPanel`. Pass `onSkillsChange`, `onTasksChange`
 * or `onToolOverridesChange` to store that list yourself; the matching prop
 * then controls it.
 */
export function useAgentAutomations({
  connectors,
  editor,
  onSkillsChange,
  onTasksChange,
  onToolOverridesChange,
  orgPolicy,
  produce,
  skills: skillsProp,
  tasks: tasksProp,
  toolOverrides: toolOverridesProp = NO_TOOL_OVERRIDES,
}: Readonly<{
  connectors: readonly AgentConnectorManifest[];
  editor: Editor;
  onSkillsChange?: (skills: readonly AgentSkillSpec[]) => void;
  onTasksChange?: (tasks: readonly ScheduledAgentTaskSpec[]) => void;
  onToolOverridesChange?: (
    toolOverrides: Readonly<Record<string, ToolGovernanceDecision>>
  ) => void;
  orgPolicy: OrgAutomationManagedPolicy;
  produce: AgentTaskRunProducer;
  skills: readonly AgentSkillSpec[];
  tasks: readonly ScheduledAgentTaskSpec[];
  toolOverrides?: Readonly<Record<string, ToolGovernanceDecision>>;
}>) {
  const [skills, updateSkills] = useAutomationValue(skillsProp, onSkillsChange);
  const [tasks, updateTasks] = useAutomationValue(tasksProp, onTasksChange);
  const [toolOverrides, updateToolOverrides] = useAutomationValue(
    toolOverridesProp,
    onToolOverridesChange
  );
  const [approvals, setApprovals] = React.useState<
    readonly ToolApprovalRequest[]
  >([]);
  const [status, setStatus] = React.useState<string | null>(null);
  const governance: AgentAutomationGovernance = {
    connectors,
    orgPolicy,
    toolOverrides,
  };

  const recordRun = (result: AgentAutomationRunResult) => {
    setApprovals((current) => [...result.approvals, ...current]);
    setStatus(result.detail);
  };
  const patchTasks = (
    match: (task: ScheduledAgentTaskSpec) => boolean,
    patch: Partial<ScheduledAgentTaskSpec>
  ) =>
    updateTasks((current) =>
      current.map((task) => (match(task) ? { ...task, ...patch } : task))
    );
  const setToolOverride = (toolName: string, rule: ToolGovernanceDecision) =>
    updateToolOverrides((current) => ({ ...current, [toolName]: rule }));

  return {
    approvals,
    decide: (request: ToolApprovalRequest, choice: ToolApprovalChoice) => {
      setApprovals((current) =>
        applyToolApprovalChoice(current, request, choice)
      );
      if (choice === 'always-ask') {
        setToolOverride(request.toolName, 'always-ask');
      }
      setStatus(
        choice === 'deny'
          ? `Denied ${request.toolName}. The run stopped.`
          : `Approved ${request.toolName}. The run resumed.`
      );
    },
    governance,
    pending: approvals.filter((item) => item.status === 'pending'),
    pinSkillDigest: (skillId: string, digestSha256: string) =>
      patchTasks((task) => task.skillId === skillId, {
        pinnedSkillDigestSha256: digestSha256,
      }),
    recordRun,
    run: async (task: ScheduledAgentTaskSpec) => {
      const result = await runScheduledAgentTask(editor, {
        governance,
        produce,
        skill: skills.find((item) => item.id === task.skillId) ?? null,
        task,
      });
      recordRun(result);
      return result;
    },
    setTaskMode: (taskId: string, executionMode: AutomationExecutionMode) =>
      patchTasks((task) => task.id === taskId, { executionMode }),
    setTasks: (
      next:
        | readonly ScheduledAgentTaskSpec[]
        | ((
            current: readonly ScheduledAgentTaskSpec[]
          ) => readonly ScheduledAgentTaskSpec[])
    ) => updateTasks(typeof next === 'function' ? next : () => next),
    setToolOverride,
    skills,
    status,
    tasks,
    toolOverrides,
    updateSkill: (next: AgentSkillSpec) =>
      updateSkills((current) =>
        current.map((item) => (item.id === next.id ? next : item))
      ),
  };
}

function ConnectorBadge({
  connector,
}: Readonly<{ connector: AgentConnectorManifest }>) {
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5 text-xs leading-none font-medium"
      data-slot="connector-badge"
    >
      {renderConnectorIcon(connector.kind, 'size-3')}
      {connector.label}
    </span>
  );
}

const DIFF_CLASSES = {
  added: 'text-emerald-700 dark:text-emerald-300',
  changed: 'text-amber-800 dark:text-amber-200',
  removed: 'text-red-700 line-through dark:text-red-300',
} as const;

/**
 * Inline or inbox approval card for one paused tool call. Shows the
 * server-classified risk, Org Managed Policy locks, and a secret-scrubbed
 * argument diff. Refuses approval when the model wrote secrets into the
 * arguments, because connectors attach credentials on the server.
 */
export function ToolApprovalCard({
  className,
  onDecide,
  request,
}: Readonly<{
  className?: string;
  onDecide?: (request: ToolApprovalRequest, choice: ToolApprovalChoice) => void;
  request: ToolApprovalRequest;
}>) {
  const titleId = React.useId();
  const { connector, evaluation, status, toolName } = request;
  const risk = classifyServerToolRisk(toolName, connector?.kind);
  const diff = computeToolArgumentDiff(request.baselineArgs, request.args);
  const secrets = detectSecretsInToolArguments(request.args);
  const decide = (choice: ToolApprovalChoice) => onDecide?.(request, choice);

  return (
    <article
      aria-labelledby={titleId}
      className={cn(
        'flex flex-col gap-2 rounded-lg border bg-card p-3 text-card-foreground shadow-sm',
        className
      )}
      data-risk={risk}
      data-slot="tool-approval-card"
      data-state={status}
    >
      <header className="flex flex-wrap items-center gap-1.5">
        <TriangleAlertIcon
          aria-hidden
          className="size-4 shrink-0 text-amber-600 dark:text-amber-400"
        />
        <h3 className="font-mono text-sm font-semibold" id={titleId}>
          {toolName}
        </h3>
        {connector && <ConnectorBadge connector={connector} />}
        <AutomationRiskPill risk={risk} />
        {isOrgLocked(evaluation) && (
          <OrgPolicyLockBadge title={evaluation.reason} />
        )}
      </header>
      <p className="text-xs text-muted-foreground">
        {request.taskName && (
          <span className="font-medium text-foreground">
            {request.taskName}:{' '}
          </span>
        )}
        {evaluation.reason}
      </p>

      {secrets.hasSecrets && (
        <p
          className="flex gap-1.5 rounded-md border border-red-300 bg-red-50 p-2 text-xs text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200"
          data-slot="tool-approval-refusal"
          role="alert"
        >
          <TriangleAlertIcon aria-hidden className="mt-px size-3.5 shrink-0" />
          <span>
            Refused: the model wrote secret-like values into{' '}
            {secrets.findings.map((finding) => finding.path).join(', ')}.
            Connectors attach credentials on the server, so this call cannot be
            approved.
          </span>
        </p>
      )}

      <section aria-label="Argument diff" data-slot="tool-argument-diff">
        <h4 className="mb-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          Argument diff
        </h4>
        {diff.length === 0 ? (
          <p className="text-xs text-muted-foreground">No argument changes.</p>
        ) : (
          <ul className="flex flex-col gap-1 rounded-md bg-muted/60 p-2 font-mono text-xs">
            {diff.map((entry) => (
              <li
                key={entry.path}
                className="min-w-0"
                data-state={entry.change}
              >
                <span className="font-semibold">{entry.path}</span>
                {entry.before !== undefined && (
                  <span
                    className={cn(
                      'block break-words',
                      entry.change === 'removed'
                        ? DIFF_CLASSES.removed
                        : 'text-muted-foreground line-through'
                    )}
                  >
                    - {entry.before}
                  </span>
                )}
                {entry.after !== undefined && (
                  <span
                    className={cn(
                      'block break-words',
                      DIFF_CLASSES[entry.change]
                    )}
                  >
                    + {entry.after}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {status === 'pending' ? (
        <div
          className="flex flex-wrap gap-1.5"
          role="group"
          aria-label="Decision"
        >
          <Button
            disabled={secrets.hasSecrets}
            onClick={() => decide('approve-once')}
            size="sm"
          >
            Approve once
          </Button>
          <Button
            disabled={secrets.hasSecrets}
            onClick={() => decide('always-ask')}
            size="sm"
            title="Approve this call and keep asking on every future call"
            variant="outline"
          >
            Always ask
          </Button>
          <Button onClick={() => decide('deny')} size="sm" variant="ghost">
            Deny
          </Button>
        </div>
      ) : (
        <p
          className={cn(
            'flex items-center gap-1 text-xs font-medium',
            status === 'approved'
              ? 'text-emerald-700 dark:text-emerald-300'
              : 'text-red-700 dark:text-red-300'
          )}
          role="status"
        >
          <ShieldCheckIcon aria-hidden className="size-3.5" />
          {status === 'approved'
            ? 'Approved. The run resumes.'
            : 'Denied. The run stops here.'}
        </p>
      )}
    </article>
  );
}

function RuleControl({
  label,
  onChange,
  value,
}: Readonly<{
  label: string;
  onChange: (rule: ToolGovernanceDecision) => void;
  value: ToolGovernanceDecision;
}>) {
  const name = React.useId();

  return (
    <fieldset
      className="inline-flex shrink-0 rounded-md border p-0.5"
      data-slot="tool-rule-control"
    >
      <legend className="sr-only">{label}</legend>
      {RULES.map((rule) => (
        <label key={rule} className="cursor-pointer">
          <input
            checked={value === rule}
            className="peer sr-only"
            name={name}
            onChange={() => onChange(rule)}
            type="radio"
            value={rule}
          />
          <span className="block rounded px-1.5 py-0.5 text-xs font-medium text-muted-foreground peer-checked:bg-primary peer-checked:text-primary-foreground peer-focus-visible:ring-2 peer-focus-visible:ring-ring">
            {AUTOMATION_RULE_LABELS[rule]}
          </span>
        </label>
      ))}
    </fieldset>
  );
}

function ConnectorCard({
  connector,
  executionMode,
  onToolOverrideChange,
  orgPolicy,
  skill,
  toolOverrides,
}: Readonly<{
  connector: AgentConnectorManifest;
  executionMode: AutomationExecutionMode;
  onToolOverrideChange: (
    toolName: string,
    decision: ToolGovernanceDecision
  ) => void;
  orgPolicy: OrgAutomationManagedPolicy;
  skill: AgentSkillSpec;
  toolOverrides: Readonly<Record<string, ToolGovernanceDecision>>;
}>) {
  const granted = new Set(connector.grantedScopes);

  return (
    <li
      className="flex flex-col gap-2 rounded-lg border p-3"
      data-slot="connector-card"
      data-state={connector.status}
    >
      <header className="flex flex-wrap items-center gap-1.5">
        {renderConnectorIcon(connector.kind, 'size-4 shrink-0')}
        <h4 className="text-sm font-semibold">{connector.label}</h4>
        <span className="text-xs text-muted-foreground">
          {connector.authKind === 'oauth2' ? 'OAuth 2.1' : 'MCP bearer'} ·{' '}
          {connector.status}
        </span>
        <code className="ml-auto text-xs text-muted-foreground">
          {shortAutomationDigest(connector.manifestDigestSha256)}
        </code>
      </header>
      <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 text-xs">
        <dt className="text-muted-foreground">Scopes</dt>
        <dd className="flex flex-wrap gap-1">
          {[
            ...new Set([
              ...connector.grantedScopes,
              ...connector.requiredScopes,
            ]),
          ].map((scope) => (
            <code
              key={scope}
              className={cn(
                'rounded bg-muted px-1',
                !granted.has(scope) &&
                  'text-red-700 line-through dark:text-red-300'
              )}
            >
              {scope}
            </code>
          ))}
        </dd>
        <dt className="text-muted-foreground">Pinned hosts</dt>
        <dd className="font-mono break-all">
          {connector.allowedHosts.join(', ')}
        </dd>
      </dl>
      <ul className="flex flex-col divide-y">
        {connector.tools.map((tool) => {
          const requested = toolOverrides[tool.name] ?? tool.defaultDecision;
          const evaluation = evaluateToolGovernance({
            connector,
            orgPolicy,
            skill,
            taskMode: executionMode,
            taskOverrides: { [tool.name]: requested },
            toolName: tool.name,
            unattended: true,
          });
          const clamped = evaluation.effectiveRule !== requested;

          return (
            <li
              key={tool.name}
              className="flex flex-wrap items-center gap-1.5 py-1.5"
              data-slot="connector-tool"
              data-state={evaluation.effectiveRule}
            >
              <span className="min-w-0 flex-1">
                <span className="block text-xs font-medium">{tool.label}</span>
                <code className="block truncate text-xs text-muted-foreground">
                  {tool.name}
                </code>
              </span>
              <AutomationRiskPill risk={evaluation.effectiveRisk} />
              <RuleControl
                label={`${tool.label} approval rule`}
                onChange={(rule) => onToolOverrideChange(tool.name, rule)}
                value={requested}
              />
              {clamped && (
                <span className="basis-full text-xs text-muted-foreground">
                  {evaluation.nonLooseningClamped ? (
                    <OrgPolicyLockBadge
                      className="mr-1"
                      title={evaluation.reason}
                    >
                      Locked to{' '}
                      {AUTOMATION_RULE_LABELS[evaluation.effectiveRule]}
                    </OrgPolicyLockBadge>
                  ) : (
                    <>
                      Runs as {AUTOMATION_RULE_LABELS[evaluation.effectiveRule]}
                      :{' '}
                    </>
                  )}
                  {evaluation.reason}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </li>
  );
}

type SkillDraft = Readonly<{
  instructions: string;
  label: string;
  name: string;
  template: string;
}>;

const SKILL_FIELDS = [
  { key: 'label', label: 'Label', multiline: false },
  { key: 'name', label: 'Slug', multiline: false },
  { key: 'instructions', label: 'Instructions', multiline: true },
  { key: 'template', label: 'Prompt template', multiline: true },
] as const;

/**
 * Visual skill editor. Every edit revalidates the skill, recomputes its
 * instruction digest, and compiles a `$` skill for `PromptEditor`. Tasks
 * pinned to an older digest refuse to fire until you re-pin.
 */
export function SkillPluginStudio({
  className,
  connectors,
  executionMode,
  onPinDigest,
  onSkillChange,
  onToolOverrideChange,
  orgPolicy,
  pinnedDigestSha256,
  skill,
  toolOverrides,
}: Readonly<{
  className?: string;
  connectors: readonly AgentConnectorManifest[];
  executionMode: AutomationExecutionMode;
  onPinDigest?: (digestSha256: string) => void;
  onSkillChange: (skill: AgentSkillSpec) => void;
  onToolOverrideChange: (
    toolName: string,
    decision: ToolGovernanceDecision
  ) => void;
  orgPolicy: OrgAutomationManagedPolicy;
  pinnedDigestSha256?: string;
  skill: AgentSkillSpec;
  toolOverrides: Readonly<Record<string, ToolGovernanceDecision>>;
}>) {
  const formId = React.useId();
  const [draft, setDraft] = React.useState<SkillDraft>(() => ({
    instructions: skill.instructions,
    label: skill.label,
    name: skill.name,
    template: skill.template ?? '',
  }));
  const [error, setError] = React.useState<string | null>(null);
  const [prevSkill, setPrevSkill] = React.useState(skill);

  // A stored skill can load after mount under the same id. The label compare
  // trims because validation trims it, so typing a trailing space is no reset.
  if (prevSkill !== skill) {
    setPrevSkill(skill);
    if (
      draft.label.trim() !== skill.label ||
      draft.name !== skill.name ||
      draft.instructions !== skill.instructions ||
      draft.template !== (skill.template ?? '')
    ) {
      setDraft({
        instructions: skill.instructions,
        label: skill.label,
        name: skill.name,
        template: skill.template ?? '',
      });
      setError(null);
    }
  }

  const compiled = compileSkillToPromptSkill(skill);
  const drift = pinnedDigestSha256
    ? detectSkillInstructionDrift(pinnedDigestSha256, skill)
    : null;

  const edit = (patch: Partial<SkillDraft>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    const result = validateSkillSpec({
      ...skill,
      ...next,
      instructionDigestSha256: undefined,
      template: next.template || undefined,
    });
    setError(result.ok ? null : result.detail);
    if (result.ok) onSkillChange(result.skill);
  };

  return (
    <div
      className={cn('flex flex-col gap-4', className)}
      data-slot="skill-plugin-studio"
    >
      <section
        aria-labelledby={`${formId}-skill`}
        className="flex flex-col gap-2"
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <PlateAiIcon aria-hidden className="size-4" />
          <h3 className="text-sm font-semibold" id={`${formId}-skill`}>
            Skill
          </h3>
          {drift && (
            <span
              className={cn(
                'inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-xs font-medium',
                drift.drifted
                  ? 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200'
                  : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200'
              )}
              data-slot="skill-drift-badge"
              data-state={drift.drifted ? 'drifted' : 'pinned'}
              role="status"
            >
              {drift.drifted ? 'Drifted' : 'Pinned'}{' '}
              {shortAutomationDigest(drift.actualDigestSha256)}
            </span>
          )}
          {drift?.drifted && onPinDigest && (
            <Button
              className="ml-auto"
              onClick={() => onPinDigest(drift.actualDigestSha256)}
              size="xs"
              variant="outline"
            >
              Re-pin tasks
            </Button>
          )}
        </div>
        {drift?.drifted && (
          <p className="text-xs text-red-700 dark:text-red-300">
            Scheduled tasks pinned to{' '}
            {shortAutomationDigest(drift.expectedDigestSha256)} refuse to run
            until you re-pin this revision.
          </p>
        )}
        {SKILL_FIELDS.map((field) => {
          const id = `${formId}-${field.key}`;
          const Control = field.multiline ? Textarea : Input;

          return (
            <div key={field.key} className="flex flex-col gap-1">
              <label className={LABEL_CLASS} htmlFor={id}>
                {field.label}
              </label>
              <Control
                aria-describedby={error ? `${formId}-error` : undefined}
                aria-invalid={error ? true : undefined}
                className={cn('text-sm', field.multiline && 'min-h-16')}
                id={id}
                onChange={(event) => edit({ [field.key]: event.target.value })}
                value={draft[field.key]}
              />
            </div>
          );
        })}
        {error && (
          <p
            className="text-xs text-red-700 dark:text-red-300"
            id={`${formId}-error`}
            role="alert"
          >
            {error}
          </p>
        )}
        <div
          className="flex flex-col gap-1 rounded-md border border-dashed p-2"
          data-slot="prompt-skill-preview"
        >
          <span className="flex flex-wrap items-center gap-1.5 text-xs">
            <code className="rounded bg-primary px-1.5 py-0.5 text-primary-foreground">
              ${compiled.name}
            </code>
            <span className="font-medium">{compiled.label}</span>
            {compiled.group && (
              <span className="text-muted-foreground">{compiled.group}</span>
            )}
          </span>
          {compiled.template && (
            <span className="text-xs text-muted-foreground">
              {compiled.template}
            </span>
          )}
        </div>
      </section>

      <section
        aria-labelledby={`${formId}-connectors`}
        className="flex flex-col gap-2"
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <Link2Icon aria-hidden className="size-4" />
          <h3 className="text-sm font-semibold" id={`${formId}-connectors`}>
            Connectors
          </h3>
          <span className="text-xs text-muted-foreground">
            Org policy {orgPolicy.policyVersion}
          </span>
        </div>
        <ul className="flex flex-col gap-2">
          {connectors.map((connector) => (
            <ConnectorCard
              key={connector.connectorId}
              connector={connector}
              executionMode={executionMode}
              onToolOverrideChange={onToolOverrideChange}
              orgPolicy={orgPolicy}
              skill={skill}
              toolOverrides={toolOverrides}
            />
          ))}
        </ul>
      </section>
    </div>
  );
}

export function AutomationModeSwitch({
  label,
  onChange,
  value,
}: Readonly<{
  label: string;
  onChange: (mode: AutomationExecutionMode) => void;
  value: AutomationExecutionMode;
}>) {
  return (
    <div
      aria-label={label}
      className="inline-flex shrink-0 rounded-md border p-0.5"
      data-slot="automation-mode-switch"
      data-state={value}
      role="group"
    >
      {(['manual', 'auto'] as const).map((mode) => (
        <button
          key={mode}
          aria-pressed={value === mode}
          className="rounded px-1.5 py-0.5 text-xs font-medium text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-primary aria-pressed:text-primary-foreground"
          onClick={() => onChange(mode)}
          type="button"
        >
          {mode === 'auto' ? 'Auto' : 'Manual'}
        </button>
      ))}
    </div>
  );
}

const CUSTOM_CRON = 'custom';

function OptionMenu({
  id,
  onValueChange,
  options,
  value,
}: Readonly<{
  id: string;
  onValueChange: (value: string) => void;
  options: ReadonlyArray<Readonly<{ label: string; value: string }>>;
  value: string;
}>) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger>
        <button
          className="flex h-8 w-full min-w-0 items-center justify-between gap-2 rounded-md border border-input bg-background px-2.5 text-sm text-foreground shadow-xs outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/50"
          data-value={value}
          id={id}
          type="button"
        >
          <span className="truncate">
            {options.find((option) => option.value === value)?.label ??
              'Select'}
          </span>
          <ChevronDownIcon
            aria-hidden
            className="size-3.5 shrink-0 text-muted-foreground"
          />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-44">
        <DropdownMenuRadioGroup onValueChange={onValueChange} value={value}>
          {options.map((option) => (
            <DropdownMenuRadioItem key={option.value} value={option.value}>
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const nextRunFromNow = (cron: ParsedAutomationCron) =>
  computeNextAutomationRunMs(cron, Date.now()) ?? undefined;

/**
 * Lists and creates recurring scheduled agent tasks. `Run now` fires a task
 * against the editor in context and collects paused tool calls in the inbox.
 */
export function ScheduledTasksPanel({
  approvals,
  className,
  governance,
  onApprovalDecide,
  onRunComplete,
  onTasksChange,
  produce,
  skills,
  tasks,
}: Readonly<{
  approvals: readonly ToolApprovalRequest[];
  className?: string;
  governance: AgentAutomationGovernance;
  onApprovalDecide?: (
    request: ToolApprovalRequest,
    choice: ToolApprovalChoice
  ) => void;
  onRunComplete?: (result: AgentAutomationRunResult) => void;
  onTasksChange: (tasks: readonly ScheduledAgentTaskSpec[]) => void;
  produce: AgentTaskRunProducer;
  skills: readonly AgentSkillSpec[];
  tasks: readonly ScheduledAgentTaskSpec[];
}>) {
  const editor = useEditor();
  const formId = React.useId();
  const [name, setName] = React.useState('Daily summary');
  const [preset, setPreset] = React.useState(
    AUTOMATION_CRON_PRESETS[0]?.id ?? CUSTOM_CRON
  );
  const [customCron, setCustomCron] = React.useState('30 8 * * 1-5');
  const [skillId, setSkillId] = React.useState(skills[0]?.id ?? '');
  const [mode, setMode] = React.useState<AutomationExecutionMode>('manual');
  const [lastRun, setLastRun] = React.useState<Record<string, string>>({});

  const { connectors, orgPolicy } = governance;
  const cron =
    preset === CUSTOM_CRON
      ? customCron
      : (AUTOMATION_CRON_PRESETS.find((item) => item.id === preset)?.cron ??
        '');
  const parsed = parseAutomationCron(cron, {
    minIntervalMinutes: orgPolicy.minCronIntervalMinutes,
  });
  const selectedSkillId = skills.some((item) => item.id === skillId)
    ? skillId
    : (skills[0]?.id ?? '');
  const skill = skills.find((item) => item.id === selectedSkillId);
  const pending = approvals.filter((item) => item.status === 'pending');

  const updateTask = (id: string, patch: Partial<ScheduledAgentTaskSpec>) =>
    onTasksChange(
      tasks.map((task) =>
        task.id === id
          ? { ...task, ...patch, revision: task.revision + 1 }
          : task
      )
    );

  const runNow = async (task: ScheduledAgentTaskSpec) => {
    const result = await runScheduledAgentTask(editor, {
      governance,
      produce,
      skill: skills.find((item) => item.id === task.skillId) ?? null,
      task,
    });
    setLastRun((current) => ({ ...current, [task.id]: result.detail }));
    onRunComplete?.(result);
  };

  const create = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!parsed.ok || !skill || !name.trim()) return;
    const connectorIds = skill.requiredConnectors;
    onTasksChange([
      ...tasks,
      {
        connectorIds,
        createdBy: 'user:you',
        cron: parsed.cron.expression,
        enabled: true,
        executionMode: mode,
        id: `task_${crypto.randomUUID().slice(0, 8)}`,
        instructions: skill.instructions,
        name: name.trim(),
        nextRunAtMs: nextRunFromNow(parsed.cron),
        pinnedConnectorDigests: Object.fromEntries(
          connectors
            .filter((connector) => connectorIds.includes(connector.connectorId))
            .map((connector) => [
              connector.connectorId,
              connector.manifestDigestSha256,
            ])
        ),
        pinnedSkillDigestSha256: skill.instructionDigestSha256,
        revision: 1,
        skillId: skill.id,
        spaceId: tasks[0]?.spaceId ?? 'workspace-default',
        targetDocId: tasks[0]?.targetDocId ?? 'document',
        tenantId: tasks[0]?.tenantId ?? 'tenant',
      },
    ]);
  };

  return (
    <div
      className={cn('flex flex-col gap-4', className)}
      data-slot="scheduled-tasks-panel"
    >
      <section
        aria-labelledby={`${formId}-tasks`}
        className="flex flex-col gap-2"
      >
        <div className="flex items-center gap-1.5">
          <CalendarIcon aria-hidden className="size-4" />
          <h3 className="text-sm font-semibold" id={`${formId}-tasks`}>
            Scheduled tasks
          </h3>
        </div>
        <ul className="flex flex-col gap-2">
          {tasks.map((task) => {
            const taskSkill = skills.find((item) => item.id === task.skillId);

            return (
              <li
                key={task.id}
                className="flex flex-col gap-1.5 rounded-lg border p-3"
                data-slot="scheduled-task"
                data-state={task.enabled ? 'active' : 'paused'}
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="min-w-0 flex-1 text-sm font-medium">
                    {task.name}
                  </span>
                  <Switch
                    aria-label={`${task.name} enabled`}
                    checked={task.enabled}
                    onCheckedChange={(enabled) =>
                      updateTask(task.id, { enabled })
                    }
                  />
                </div>
                <p className="text-xs text-muted-foreground">
                  <code>{task.cron}</code> · {describeAutomationCron(task.cron)}{' '}
                  · next {formatAutomationUtc(task.nextRunAtMs)}
                </p>
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <code className="rounded bg-muted px-1">
                    ${taskSkill?.name ?? task.skillId}
                  </code>
                  {task.connectorIds.map((id) => {
                    const connector = connectors.find(
                      (c) => c.connectorId === id
                    );
                    return connector ? (
                      <ConnectorBadge key={id} connector={connector} />
                    ) : null;
                  })}
                  <span className="ml-auto flex items-center gap-1.5">
                    <AutomationModeSwitch
                      label={`${task.name} mode`}
                      onChange={(executionMode) =>
                        updateTask(task.id, { executionMode })
                      }
                      value={task.executionMode}
                    />
                    <Button
                      onClick={() => void runNow(task)}
                      size="xs"
                      variant="outline"
                    >
                      <PlayIcon aria-hidden />
                      Run now
                    </Button>
                  </span>
                </div>
                {lastRun[task.id] && (
                  <p className="text-xs text-muted-foreground" role="status">
                    {lastRun[task.id]}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      </section>

      <form
        aria-labelledby={`${formId}-new`}
        className="flex flex-col gap-2 rounded-lg border border-dashed p-3"
        onSubmit={create}
      >
        <h3 className="text-sm font-semibold" id={`${formId}-new`}>
          New scheduled task
        </h3>
        <div className="flex flex-col gap-1">
          <label className={LABEL_CLASS} htmlFor={`${formId}-name`}>
            Name
          </label>
          <Input
            id={`${formId}-name`}
            onChange={(event) => setName(event.target.value)}
            value={name}
          />
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <label className={LABEL_CLASS} htmlFor={`${formId}-preset`}>
              Schedule (UTC)
            </label>
            <OptionMenu
              id={`${formId}-preset`}
              onValueChange={setPreset}
              options={[
                ...AUTOMATION_CRON_PRESETS.map((item) => ({
                  label: item.label,
                  value: item.id,
                })),
                { label: 'Custom cron', value: CUSTOM_CRON },
              ]}
              value={preset}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label className={LABEL_CLASS} htmlFor={`${formId}-skill`}>
              Skill
            </label>
            <OptionMenu
              id={`${formId}-skill`}
              onValueChange={setSkillId}
              options={skills.map((item) => ({
                label: item.label,
                value: item.id,
              }))}
              value={selectedSkillId}
            />
          </div>
        </div>
        {preset === CUSTOM_CRON && (
          <div className="flex flex-col gap-1">
            <label className={LABEL_CLASS} htmlFor={`${formId}-cron-input`}>
              Cron (minute hour day month weekday)
            </label>
            <Input
              aria-describedby={`${formId}-cron`}
              id={`${formId}-cron-input`}
              aria-invalid={parsed.ok ? undefined : true}
              className="font-mono"
              onChange={(event) => setCustomCron(event.target.value)}
              value={customCron}
            />
          </div>
        )}
        <p
          className={cn(
            'text-xs',
            parsed.ok
              ? 'text-muted-foreground'
              : 'text-red-700 dark:text-red-300'
          )}
          id={`${formId}-cron`}
          role={parsed.ok ? undefined : 'alert'}
        >
          {parsed.ok ? <code>{parsed.cron.expression}</code> : parsed.detail}
          {parsed.ok &&
            skill &&
            skill.requiredConnectors.length > 0 &&
            ` · uses ${skill.requiredConnectors.join(', ')}`}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <AutomationModeSwitch
            label="New task mode"
            onChange={setMode}
            value={mode}
          />
          <Button
            className="ml-auto"
            disabled={!parsed.ok || !skill || !name.trim()}
            size="sm"
            type="submit"
          >
            Create task
          </Button>
        </div>
      </form>

      <section
        aria-labelledby={`${formId}-inbox`}
        className="flex flex-col gap-2"
      >
        <div className="flex items-center gap-1.5">
          <ListTodoIcon aria-hidden className="size-4" />
          <h3 className="text-sm font-semibold" id={`${formId}-inbox`}>
            Approval inbox
          </h3>
          <span
            aria-label={`${pending.length} pending`}
            className="rounded-full bg-muted px-1.5 text-xs font-medium tabular-nums"
            data-slot="approval-inbox-count"
          >
            {pending.length}
          </span>
        </div>
        {approvals.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            Paused tool calls wait here until someone approves or denies them.
          </p>
        ) : (
          approvals.map((request) => (
            <ToolApprovalCard
              key={request.approvalId}
              onDecide={onApprovalDecide}
              request={request}
            />
          ))
        )}
      </section>
    </div>
  );
}
