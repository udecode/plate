// Friction queue projection and CLI command handler for Local CI.
import { createHash } from 'node:crypto';
import { join } from 'node:path';

import { withDirLock } from './local-ci-locks.mjs';
import {
  appendLocalCiEvent,
  localCiFiles,
  readLocalCiEvents,
} from './local-ci-store.mjs';

const OUTCOMES = ['fixed', 'issue', 'dropped'];
const FIXED_BY = ['fix', 'same', 'commit'];
const MAX_FAILURES = 2;

const lineOf = (ref) => {
  const match =
    typeof ref === 'string' ? ref.match(/^(.+)-(0|[1-9]\d*)$/u) : null;
  return match ? { id: match[1], n: Number(match[2]) } : null;
};

const opensItem = (verdict) =>
  verdict.outcome === 'fixed' && verdict.commit === undefined;

const filled = (value) => typeof value === 'string' && value.trim() !== '';

const agentFrictionId = (sig) =>
  `agent-${createHash('sha1').update(sig).digest('hex').slice(0, 10)}`;

export const frictionQueue = (events) => {
  const reports = new Map();
  const judged = new Set();
  const items = new Map();
  const agentItems = new Map();
  const history = [];
  for (const event of events) {
    if (event.kind === 'friction' && !reports.has(event.id)) {
      reports.set(event.id, event);
    } else if (event.kind === 'friction-agent' && !agentItems.has(event.id)) {
      agentItems.set(event.id, {
        at: event.at,
        closed: null,
        detail: event.detail,
        id: event.id,
        kind: event.category ?? 'tooling',
        sig: event.sig,
        waiters: [
          ...new Set(Array.isArray(event.waiters) ? event.waiters : []),
        ],
      });
    } else if (
      event.kind === 'friction-waiter' &&
      agentItems.has(event.item) &&
      filled(event.threadId)
    ) {
      const entry = agentItems.get(event.item);
      if (!entry.closed && !entry.waiters.includes(event.threadId)) {
        entry.waiters.push(event.threadId);
      }
    } else if (event.kind === 'friction-judged') {
      for (const verdict of event.verdicts) {
        const { id, n } = lineOf(verdict.line);
        const report = reports.get(id);
        judged.add(id);
        const entry = {
          at: event.at,
          from: report?.from,
          text: report?.lines[n],
          ...verdict,
        };
        history.push(entry);
        if (opensItem(verdict)) {
          items.set(verdict.line, {
            entry,
            failures: 0,
            fix: verdict.fix ?? items.get(verdict.same)?.fix,
            running: false,
          });
        }
      }
    } else if (event.kind === 'friction-done' && agentItems.has(event.item)) {
      const entry = agentItems.get(event.item);
      entry.closed = event.commit
        ? { commit: event.commit }
        : event.issue
          ? { issue: event.issue }
          : { reason: event.reason };
    } else if (event.kind?.startsWith('friction-') && items.has(event.item)) {
      const item = items.get(event.item);
      item.running = event.kind === 'friction-start';
      if (event.kind === 'friction-failed') item.failures += 1;
      if (event.kind === 'friction-done') {
        item.closed = event.commit
          ? { commit: event.commit }
          : event.issue
            ? { issue: event.issue }
            : event.reason
              ? { reason: event.reason }
              : { task: event.task };
      }
    }
  }
  for (const item of items.values()) {
    const target = items.get(item.entry.same);
    const propagated = target?.closed?.issue
      ? { issue: target.closed.issue }
      : target?.closed?.reason
        ? { reason: target.closed.reason }
        : target?.closed?.task
          ? { task: target.closed.task }
          : null;
    if (!item.closed && propagated) {
      item.closed = propagated;
    }
    if (item.closed) Object.assign(item.entry, item.closed);
    item.state = item.closed
      ? 'closed'
      : target && !target.closed
        ? 'waiting'
        : item.failures >= MAX_FAILURES
          ? 'stuck'
          : 'open';
  }
  const inState = (state) =>
    [...items.values()]
      .filter((item) => item.state === state)
      .map((item) => ({
        ...(item.entry.same === undefined
          ? {}
          : {
              after: items.get(item.entry.same).closed?.commit,
              same: item.entry.same,
            }),
        failures: item.failures,
        fix: item.fix,
        from: item.entry.from,
        id: item.entry.line,
        line: item.entry.text,
        running: item.running,
      }));
  const agentOpen = [...agentItems.values()]
    .filter((entry) => !entry.closed)
    .map(({ at, detail, id, kind, sig, waiters }) => ({
      at,
      detail,
      id,
      kind,
      sig,
      waiters: [...waiters],
    }));
  return {
    agentOpen,
    history,
    open: inState('open'),
    stuck: inState('stuck'),
    unjudged: [...reports.values()].filter((report) => !judged.has(report.id)),
    waiting: inState('waiting'),
  };
};

const outcomeError = (verdict, items) => {
  if (!OUTCOMES.includes(verdict.outcome)) {
    return `the outcome is ${OUTCOMES.join(', ')}`;
  }
  if (verdict.outcome === 'issue') {
    return filled(verdict.issue) ? null : 'an issue outcome names its issue';
  }
  if (verdict.outcome === 'dropped') {
    return filled(verdict.reason) ? null : 'a dropped line names its reason';
  }
  const given = FIXED_BY.filter((key) => verdict[key] !== undefined);
  if (given.length !== 1 || !filled(verdict[given[0]])) {
    return 'a fixed line names exactly one of fix, same or commit';
  }
  return given[0] === 'same' && !items.has(verdict.same)
    ? `same names ${verdict.same}, which opened no fix item`
    : null;
};

const verdictsError = (events, verdicts) => {
  if (!Array.isArray(verdicts) || verdicts.length === 0) {
    return 'verdicts holds no verdict';
  }
  const queue = frictionQueue(events);
  const waiting = new Map(queue.unjudged.map((report) => [report.id, report]));
  const items = new Set(
    queue.history.filter(opensItem).map((entry) => entry.line)
  );
  const seen = new Set();
  for (const verdict of verdicts) {
    const ref = lineOf(verdict?.line);
    const report = ref && waiting.get(ref.id);
    if (!report || ref.n >= report.lines.length) {
      return `${verdict?.line} is no line of an unjudged friction report`;
    }
    if (seen.has(verdict.line)) return `${verdict.line} has two outcomes`;
    seen.add(verdict.line);
    const error = outcomeError(verdict, items);
    if (error) return `${verdict.line}: ${error}`;
    if (opensItem(verdict)) items.add(verdict.line);
  }
  for (const id of new Set([...seen].map((ref) => lineOf(ref).id))) {
    const missing = waiting
      .get(id)
      .lines.findIndex((_, n) => !seen.has(`${id}-${n}`));
    if (missing !== -1) return `${id}-${missing} has no outcome`;
  }
  return null;
};

const reportError = (report) =>
  !filled(report?.id) || !filled(report?.from)
    ? 'a report names its id and from'
    : !Array.isArray(report.lines) ||
        report.lines.length === 0 ||
        !report.lines.every(filled)
      ? 'a report holds one or more lines'
      : null;

const FRICTION_USAGE = `Usage: node tooling/scripts/local-ci.mjs friction <command>
  add        queue one zbot session's report, read as JSON from stdin:
             {"id": "<report id>", "from": "<where>", "lines": ["<what | fix>"]}
             a report id already queued adds nothing
  add-agent  persist an agent FRICTION ping from stdin JSON:
             {"sig": "<signature>", "kind": "<tooling|skill|pstack|t3>", "detail": "<text>", "blocking"?: "<threadId>"}
             deduplicates open signatures and records blocking waiter threadIds
  list       print the queue as JSON: unjudged reports, open, waiting, stuck,
             agentOpen items, and every verdict
  next       print the first open fix item and counts of unjudged, stuck, and
             agentOpen items
  judged     record the verdicts JSON read from stdin
  start      --item <id>   a fix agent starts on an open item
  failed     --item <id>   the fix agent ended and left its item open
  done       --item <id> (--commit <sha> | --issue <ref> | --reason <text>)   close the item`;

const FLAGS = {
  done: { need: ['--item'], one: ['--commit', '--issue', '--reason'] },
  failed: { need: ['--item'] },
  start: { need: ['--item'] },
};

const readFlags = (args, { need = [], one = [] }) => {
  const values = {};
  for (let at = 0; at < args.length; at += 2) {
    const [name, value] = [args[at], args[at + 1]];
    if (![...need, ...one].includes(name) || name in values) return null;
    if (!value?.trim() || value.startsWith('--')) return null;
    values[name] = value.trim();
  }
  return need.every((name) => name in values) ? values : null;
};

const readStdin = (input) => {
  try {
    return { value: JSON.parse(input()) };
  } catch (error) {
    return { error: `stdin is not JSON: ${error.message}` };
  }
};

const agentFrictionError = (report) =>
  !filled(report?.sig) || !filled(report?.detail)
    ? 'an agent friction report names its sig and detail'
    : report.kind !== undefined && !filled(report.kind)
      ? 'kind must be non-empty when given'
      : report.blocking !== undefined && !filled(report.blocking)
        ? 'blocking must be a non-empty threadId when given'
        : null;

export const frictionCommand = (gitCommonDir, [command, ...args], input) => {
  const refuse = (why) => {
    console.error(
      why ? `[local-ci] friction ${command}: ${why}` : FRICTION_USAGE
    );
    return 1;
  };
  if (command === 'list' || command === 'next') {
    if (args.length > 0) return refuse();
    const queue = frictionQueue(readLocalCiEvents(gitCommonDir));
    console.info(
      command === 'list'
        ? JSON.stringify(queue, null, 2)
        : JSON.stringify({
            agentOpen: queue.agentOpen.length,
            item: queue.open[0] ?? null,
            stuck: queue.stuck.length,
            unjudged: queue.unjudged.length,
          })
    );
    return 0;
  }
  const { home } = localCiFiles(gitCommonDir);
  return withDirLock(join(home, 'events.lock'), () => {
    if (command === 'add' || command === 'add-agent' || command === 'judged') {
      if (args.length > 0) return refuse();
      const { error, value } = readStdin(input);
      if (error) return refuse(error);
      const events = readLocalCiEvents(gitCommonDir);
      if (command === 'judged') {
        const why = verdictsError(events, value?.verdicts);
        if (why) return refuse(why);
        appendLocalCiEvent(gitCommonDir, {
          kind: 'friction-judged',
          verdicts: value.verdicts,
        });
        console.info(
          `[local-ci] friction judged ${value.verdicts.length} line(s)`
        );
        return 0;
      }
      if (command === 'add-agent') {
        const why = agentFrictionError(value);
        if (why) return refuse(why);
        const sig = value.sig.trim();
        const blocking = value.blocking?.trim() || null;
        const queue = frictionQueue(events);
        const existing = queue.agentOpen.find((entry) => entry.sig === sig);
        if (existing) {
          const waiters = [...existing.waiters];
          if (blocking && !waiters.includes(blocking)) {
            appendLocalCiEvent(gitCommonDir, {
              item: existing.id,
              kind: 'friction-waiter',
              threadId: blocking,
            });
            waiters.push(blocking);
          }
          console.info(
            JSON.stringify({ action: 'deduped', id: existing.id, waiters })
          );
          return 0;
        }
        const id = agentFrictionId(sig);
        const waiters = blocking ? [blocking] : [];
        appendLocalCiEvent(gitCommonDir, {
          category: value.kind?.trim() || 'tooling',
          detail: value.detail.trim(),
          id,
          kind: 'friction-agent',
          sig,
          waiters,
          wake: false,
        });
        console.info(JSON.stringify({ action: 'opened', id, waiters }));
        return 0;
      }
      const why = reportError(value);
      if (why) return refuse(why);
      const id = value.id.trim();
      if (
        events.some((event) => event.kind === 'friction' && event.id === id)
      ) {
        console.info(`[local-ci] friction ${id} is already queued`);
        return 0;
      }
      appendLocalCiEvent(gitCommonDir, {
        from: value.from.trim(),
        id,
        kind: 'friction',
        lines: value.lines.map((line) => line.trim()),
        wake: true,
      });
      console.info(`[local-ci] friction ${id}: ${value.lines.length} line(s)`);
      return 0;
    }
    const queue = frictionQueue(readLocalCiEvents(gitCommonDir));
    const flags = FLAGS[command] && readFlags(args, FLAGS[command]);
    if (!flags) return refuse();
    const id = flags['--item'];
    const open = queue.open.find((item) => item.id === id);
    const stuck = queue.stuck.find((item) => item.id === id);
    const agentItem = queue.agentOpen.find((item) => item.id === id);
    if (command === 'failed' && !open?.running) {
      console.info(`[local-ci] friction ${id} has no running fix to count`);
      return 0;
    }
    if (command === 'start' && !open) {
      return refuse(`${id} is no open friction item`);
    }
    if (command === 'done') {
      if (!open && !stuck && !agentItem) {
        return refuse(`${id} is no open or stuck friction item`);
      }
      const closes = ['--commit', '--issue', '--reason'].filter(
        (flag) => flag in flags
      );
      if (closes.length !== 1) {
        return refuse(
          'done takes exactly one of --commit, --issue, or --reason'
        );
      }
    }
    appendLocalCiEvent(gitCommonDir, {
      item: id,
      kind: `friction-${command}`,
      ...(flags['--commit'] ? { commit: flags['--commit'] } : {}),
      ...(flags['--issue'] ? { issue: flags['--issue'] } : {}),
      ...(flags['--reason'] ? { reason: flags['--reason'] } : {}),
    });
    if (command === 'done' && agentItem) {
      console.info(JSON.stringify({ id, waiters: agentItem.waiters }));
    } else {
      console.info(`[local-ci] friction ${command} ${id}`);
    }
    return 0;
  });
};
