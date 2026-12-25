import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  changedSince,
  isSplit,
  pairedCommit,
  showAt,
  untrackedFiles,
} from '../private-files.mjs';
import { leaves } from './trace.mjs';

const FULL_TRACE_TRIGGERS = [
  'bunfig.toml',
  'config/',
  'package.json',
  'pnpm-workspace.yaml',
  'tooling/config/',
  'tooling/scripts/check-step-reads.mjs',
  'tooling/scripts/step-reads/',
  'tooling/scripts/step-reads-preload.mjs',
  'tsconfig.json',
  'turbo.json',
];

const matchesTrigger = (file) =>
  FULL_TRACE_TRIGGERS.some((trigger) =>
    trigger.endsWith('/') ? file.startsWith(trigger) : file === trigger
  );

const parseStepsArray = (source) => {
  const marker = 'export const steps = [';
  const start = source.indexOf(marker);
  if (start === -1) return null;
  const openBracket = start + marker.length - 1;
  let depth = 0;
  let quote = null;
  let lineComment = false;
  let blockComment = false;
  let itemStart = openBracket + 1;
  const items = [];
  for (let i = openBracket; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];
    if (lineComment) {
      if (ch === '\n') lineComment = false;
      continue;
    }
    if (blockComment) {
      if (ch === '*' && next === '/') {
        blockComment = false;
        i += 1;
      }
      continue;
    }
    if (quote) {
      if (ch === '\\') {
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '/' && next === '/') {
      lineComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      blockComment = true;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '[' || ch === '{' || ch === '(') {
      depth += 1;
    } else if (ch === ']' || ch === '}' || ch === ')') {
      depth -= 1;
      if (depth === 0) {
        const tail = source.slice(itemStart, i).trim();
        if (tail) items.push(tail);
        return {
          after: source.slice(i + 1),
          before: source.slice(0, openBracket),
          items,
        };
      }
    } else if (ch === ',' && depth === 1) {
      const entry = source.slice(itemStart, i).trim();
      if (entry) items.push(entry);
      itemStart = i + 1;
    }
  }
  return null;
};

const stepNameOfChunk = (chunk) => {
  const match =
    /^\{\s*(?:\/\/[^\n]*\n\s*|\/\*[\s\S]*?\*\/\s*)*name:\s*['"]([^'"]+)['"]/u.exec(
      chunk
    );
  return match?.[1] ?? null;
};

const changedStepsInCheckMjs = (oldSource, newSource) => {
  const prev = parseStepsArray(oldSource);
  const curr = parseStepsArray(newSource);
  if (!prev || !curr) return null;
  if (prev.before !== curr.before || prev.after !== curr.after) return null;
  const splitChunks = (items) => {
    const named = new Map();
    const unnamed = [];
    for (const item of items) {
      const name = stepNameOfChunk(item);
      if (name) named.set(name, item);
      else unnamed.push(item);
    }
    return { named, unnamed };
  };
  const oldChunks = splitChunks(prev.items);
  const newChunks = splitChunks(curr.items);
  if (
    oldChunks.unnamed.length !== newChunks.unnamed.length ||
    oldChunks.unnamed.some((chunk, index) => chunk !== newChunks.unnamed[index])
  ) {
    return null;
  }
  const changed = new Set();
  for (const [name, chunk] of newChunks.named) {
    if (oldChunks.named.get(name) !== chunk) changed.add(name);
  }
  return changed;
};

export const selectIncrementalSteps = (
  allKeyed,
  baseRef,
  { checkModule, root }
) => {
  const { planAffected, planStepAffected } = checkModule;
  if (isSplit(root) && !pairedCommit(root, baseRef)) {
    console.info(
      `[step-reads] cannot pair --base ${baseRef} with private half; tracing all ${allKeyed.length} keyed steps`
    );
    return allKeyed;
  }
  const diffFiles = changedSince(root, baseRef);
  if (diffFiles === null) {
    console.info(
      `[step-reads] cannot resolve --base ${baseRef}; tracing all ${allKeyed.length} keyed steps`
    );
    return allKeyed;
  }
  const changed = [...new Set([...diffFiles, ...untrackedFiles(root)])];
  if (changed.length === 0) {
    console.info(
      `[step-reads] no files changed since ${baseRef}; tracing 0 of ${allKeyed.length} keyed steps`
    );
    return [];
  }
  if (changed.some(matchesTrigger)) {
    console.info(
      `[step-reads] global or tracer files changed since ${baseRef}; tracing all ${allKeyed.length} keyed steps`
    );
    return allKeyed;
  }
  const isStepRegistryFile = (file) =>
    file === 'tooling/scripts/check.mjs' ||
    /^tooling\/scripts\/check\/steps-(?!formal\.mjs$).+\.mjs$/u.test(file);
  const changedStepNames = new Set();
  for (const stepFile of changed.filter(isStepRegistryFile)) {
    const oldCheck = showAt(root, baseRef, stepFile);
    if (oldCheck.status !== 0) {
      console.info(
        `[step-reads] ${stepFile} changed since ${baseRef}; tracing all ${allKeyed.length} keyed steps`
      );
      return allKeyed;
    }
    const newCheck = readFileSync(path.join(root, stepFile), 'utf-8');
    const diffed = changedStepsInCheckMjs(oldCheck.stdout, newCheck);
    if (diffed === null) {
      console.info(
        `[step-reads] shared logic in ${stepFile} changed since ${baseRef}; tracing all ${allKeyed.length} keyed steps`
      );
      return allKeyed;
    }
    for (const name of diffed) changedStepNames.add(name);
  }
  const otherChanged = changed.filter((file) => !isStepRegistryFile(file));
  const changedBasenames = new Set(
    otherChanged.map((file) => path.basename(file))
  );
  const picked = allKeyed.filter((step) => {
    if (
      changedStepNames.has(step.name) ||
      (step.readsCoveredBy ?? []).some((owner) => changedStepNames.has(owner))
    ) {
      return true;
    }
    if (otherChanged.length === 0) return false;
    if (planStepAffected) {
      if (planStepAffected(step, otherChanged, otherChanged)) return true;
    } else if (
      planAffected(otherChanged, otherChanged).some(
        ({ command, step: planned }) => command && planned.name === step.name
      )
    ) {
      return true;
    }
    if (step.readsRun) {
      return leaves(root, step.readsRun).some(({ command }) =>
        command
          .split(/[\s"'`;&|()]+/u)
          .some((token) => changedBasenames.has(path.basename(token)))
      );
    }
    return false;
  });
  console.info(
    `[step-reads] incremental since ${baseRef}: tracing ${picked.length} of ${allKeyed.length} keyed steps${picked.length > 0 ? ` (${picked.map((step) => step.name).join(', ')})` : ''}`
  );
  return picked;
};
