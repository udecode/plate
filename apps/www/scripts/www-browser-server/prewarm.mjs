import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { get as httpGet } from 'node:http';
import { get as httpsGet } from 'node:https';

import {
  orderPrewarmRoutes,
  staticParamsFamily,
} from '../www-browser-prewarm.mjs';

const PREWARM_CONCURRENCY = 6;

export const requestReady = (url, timeoutMs, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Aborted'));
      return;
    }

    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      fn(value);
    };

    const request = (url.protocol === 'https:' ? httpsGet : httpGet)(
      url,
      (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.once('end', () => {
          finish(resolve, {
            body: Buffer.concat(chunks).toString('utf-8'),
            statusCode: response.statusCode ?? 0,
          });
        });
        response.once('error', (error) => finish(reject, error));
      }
    );

    const onAbort = () => {
      request.destroy(new Error('Aborted'));
    };

    signal?.addEventListener('abort', onAbort, { once: true });
    request.setTimeout(Math.max(1000, timeoutMs), () => {
      request.destroy(new Error(`Timed out probing ${url}`));
    });
    request.once('error', (error) => finish(reject, error));
  });

export const waitForReadyEndpoint = async (
  url,
  timeoutMs = 60_000,
  intervalMs = 15
) => {
  const deadline = Date.now() + timeoutMs;
  let lastResponse = null;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const response = await requestReady(url, deadline - Date.now());
      if (response.statusCode === 200) {
        return response;
      }
      lastResponse = response;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => {
      setTimeout(resolve, intervalMs);
    });
  }
  if (lastResponse) return lastResponse;
  throw lastError instanceof Error
    ? lastError
    : new Error(`Timed out waiting for ${url}`);
};

export const readWarmState = (statePath) => {
  if (!statePath || !existsSync(statePath)) return new Set();
  try {
    const parsed = JSON.parse(readFileSync(statePath, 'utf-8'));
    return new Set(Array.isArray(parsed) ? parsed : []);
  } catch {
    return new Set();
  }
};

export const recordWarmedRoutes = (statePath, routes) => {
  if (!statePath || routes.length === 0) return;
  const warmed = readWarmState(statePath);
  for (const route of routes) warmed.add(route);
  writeFileSync(statePath, `${JSON.stringify([...warmed])}\n`, 'utf-8');
};

export const prewarmRoutes = async (
  baseURL,
  routes,
  deadline,
  signal,
  { alreadyWarmed = new Set(), concurrency = PREWARM_CONCURRENCY } = {}
) => {
  const pending = orderPrewarmRoutes(routes).filter(
    (route) => !alreadyWarmed.has(route)
  );
  if (pending.length === 0) return [];

  const warmedStaticFamilies = new Set(
    [...alreadyWarmed].map((route) => staticParamsFamily(route)).filter(Boolean)
  );
  const sequentialStatic = [];
  const parallelStaticByFamily = new Map();
  const readyParallelStatic = [];
  const parallelIndependent = [];

  // Next.js dev updates prerender-manifest.json with non-atomic readFile +
  // writeFile inside getStaticPaths. Warm one route per unwarmed
  // generateStaticParams family sequentially first, then warm sibling routes
  // concurrently once their family's leader finishes. Routes without
  // generateStaticParams compile independently in parallel.
  for (const route of pending) {
    const spFamily = staticParamsFamily(route);
    if (!spFamily) {
      parallelIndependent.push(route);
    } else if (warmedStaticFamilies.has(spFamily)) {
      const familyBucket = parallelStaticByFamily.get(spFamily);
      if (familyBucket) familyBucket.push(route);
      else readyParallelStatic.push(route);
    } else {
      warmedStaticFamilies.add(spFamily);
      sequentialStatic.push({ family: spFamily, route });
      parallelStaticByFamily.set(spFamily, []);
    }
  }

  const warmOne = async (route) => {
    if (signal?.aborted) return;
    const response = await requestReady(
      new URL(route, baseURL),
      Math.max(1000, deadline - Date.now()),
      signal
    );

    if (response.statusCode >= 500) {
      throw new Error(
        `Managed www server at ${baseURL} returned ${response.statusCode} while prewarming ${route}`
      );
    }
  };

  const warmPool = async (batch, limit) => {
    if (batch.length === 0 || signal?.aborted) return;
    let cursor = 0;
    const workerCount = Math.min(limit, batch.length);
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (cursor < batch.length) {
          if (signal?.aborted) return;
          const index = cursor;
          cursor += 1;
          await warmOne(batch[index]);
        }
      })
    );
  };

  // On a cold Next dev server with multiple independent route trees (e.g. /,
  // /blocks/playground, /dev/*), warm the first static-params route alone so
  // Turbopack builds the shared React/Plate/layout graph once without multi-way
  // contention, then warm its siblings and remaining routes in parallel.
  const coldBaseGraph =
    alreadyWarmed.size === 0 &&
    sequentialStatic.length > 0 &&
    parallelIndependent.length >= 2;
  const remainingSequential = coldBaseGraph
    ? sequentialStatic.slice(1)
    : sequentialStatic;
  const unlockedStatic = [...readyParallelStatic];

  if (coldBaseGraph) {
    await warmOne(sequentialStatic[0].route);
    unlockedStatic.push(
      ...(parallelStaticByFamily.get(sequentialStatic[0].family) ?? [])
    );
  }

  const siblingTasks = [];
  const warmStaticLeaders = async () => {
    for (const entry of remainingSequential) {
      await warmOne(entry.route);
      const siblings = parallelStaticByFamily.get(entry.family) ?? [];
      if (siblings.length > 0) {
        siblingTasks.push(warmPool(siblings, concurrency));
      }
    }
  };

  const concurrentBatch = [...parallelIndependent, ...unlockedStatic];
  const concurrentLimit = Math.max(
    1,
    concurrency - (remainingSequential.length > 0 ? 1 : 0)
  );

  await Promise.all([
    warmStaticLeaders(),
    warmPool(concurrentBatch, concurrentLimit),
  ]);
  await Promise.all(siblingTasks);

  return pending;
};
