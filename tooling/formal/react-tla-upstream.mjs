import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

const UPSTREAM_PROFILES = [
  'l5/library-contracts/SelectorStore.alt.cfg',
  'l5/library-contracts/SelectorStore.cfg',
  'l0/external-store/StoreAttempts.cfg',
  'l0/external-store/HydrationOwnership.cfg',
  'l0/refs/RefsRefinement.cfg',
];

const UPSTREAM_CONFORMANCE = [
  [
    'conformance',
    '--source',
    'release',
    '--mode',
    'production',
    '--host',
    'mutation',
    '--leaf',
    'strict-mode',
    '--strict',
  ],
  [
    'conformance',
    '--source',
    'release',
    '--mode',
    'production',
    '--host',
    'mutation',
    '--leaf',
    'render-commit',
  ],
];

function runReactTlaCli(formalDir, cliArgs) {
  const t0 = performance.now();
  const cliBin = path.join(
    formalDir,
    'node_modules/@0no-co/react-tla/src/cli/react-tla.mjs'
  );
  const res = spawnSync(process.execPath, [cliBin, ...cliArgs], {
    cwd: formalDir,
    encoding: 'utf-8',
    maxBuffer: 32 * 1024 * 1024,
  });
  return {
    elapsedMs: Math.round(performance.now() - t0),
    pass: res.status === 0,
    status: res.status ?? 1,
    stderr: (res.stderr ?? '').trim(),
    stdout: (res.stdout ?? '').trim(),
  };
}

function runUpstreamStorePublicationProof(formalDir, api) {
  const t0 = performance.now();
  const pkgRoot = path.join(formalDir, 'node_modules/@0no-co/react-tla');
  const read = (rel) => readFileSync(path.join(pkgRoot, rel), 'utf-8');
  const source = read('tree/l0/external-store/StorePublication.tla');
  const helpers = {
    'ExternalStoreContract.tla': read(
      'public/contracts/ExternalStoreContract.tla'
    ),
    'ExternalStoreEnvironment.tla': read(
      'public/environments/ExternalStoreEnvironment.tla'
    ),
  };
  const config = read('tree/l0/external-store/StorePublication.cfg').replace(
    /INVARIANTS .*/,
    'INVARIANT PublishedProjection'
  );

  // Live captureReleaseTrace matching StorePublication.tla's two-state external store
  let roVersion = 0;
  const listeners = new Set();
  const subscribe = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const labels = ['server', 'client'];
  const artifact = 'plate-store-publication-v1';
  const StorePublicationProbe = (R) => {
    const text = labels[roVersion];
    R.useSyncExternalStore(subscribe, () => `v${roVersion}`);
    return text;
  };
  const capture = api.captureReleaseTrace({
    artifact,
    component: StorePublicationProbe,
    steps({ drain, input }) {
      drain();
      input('toggleReadOnly', () => {
        roVersion += 1;
        for (const notify of listeners) notify();
      });
    },
  });

  const expected = new Map([
    ['v0', 'server'],
    ['v1', 'client'],
  ]);
  const replay = api.replayStoreTrace({
    ...capture,
    project: (token) => expected.get(token),
    reactTlaRevision: api.reactTlaRevision(),
  });
  assert.ok(
    replay.accepted && replay.rejectedTampered,
    replay.reason ?? 'replayStoreTrace rejected live capture'
  );

  const claim = api.withScratch('plate-rtla-pub-', (dir) => {
    const run = (label, model, cfg = config) => {
      const home = path.join(dir, label);
      const file = api.stageProfile(
        home,
        'StorePublication',
        model,
        cfg,
        helpers
      );
      assert.deepEqual(api.auditPublicBoundary([file]).requiredPremises, []);
      return {
        file,
        result: api.checkModule(
          'StorePublication.tla',
          'StorePublication.cfg',
          home
        ),
      };
    };
    const pristine = run('control', source);
    const fault = run(
      'stale',
      source.replace("Env!Publish(text')", 'Env!Publish(Project(sampled))')
    );
    const witness = run(
      'witness',
      source.replace('====', 'NeverClient == text # "client"\n===='),
      config.replace('PublishedProjection', 'NeverClient')
    );
    const grade = api.consumerVerdict({
      faults: { PublishedProjection: fault.result },
      modelFiles: [pristine.file],
      pristine: pristine.result,
      pristineConfig: config,
      projection: 'drained',
      properties: [
        {
          name: 'PublishedProjection',
          statement:
            'Each drained Plate external-store text matches its store version.',
        },
      ],
      replay,
      replayMapping: {
        PublishedProjection: {
          artifact,
          inputs: ['toggleReadOnly'],
          model: 'StorePublication',
          observer: 'StoreReplay',
          property: 'StoreAgreement',
        },
      },
      witnesses: [{ name: 'NeverClient', run: witness.result }],
    });
    assert.equal(grade.pass, true, grade.expected);
    return grade.claim;
  });

  return {
    elapsedMs: Math.round(performance.now() - t0),
    evidence: claim.evidence,
    pass: true,
    states: replay.states,
    verdict: claim.verdict,
  };
}

export function runUpstreamSuite(formalDir, api) {
  const t0 = performance.now();
  const profiles = [];
  for (const profile of UPSTREAM_PROFILES) {
    const r = runReactTlaCli(formalDir, ['check', '--only', profile]);
    profiles.push({
      elapsedMs: r.elapsedMs,
      name: profile,
      pass: r.pass,
      ...(r.pass ? {} : { error: r.stderr || r.stdout }),
    });
  }
  const conformance = [];
  for (const args of UPSTREAM_CONFORMANCE) {
    const leaf = args[args.indexOf('--leaf') + 1];
    const r = runReactTlaCli(formalDir, args);
    conformance.push({
      elapsedMs: r.elapsedMs,
      leaf,
      pass: r.pass,
      ...(r.pass ? {} : { error: r.stderr || r.stdout }),
    });
  }
  let storePublication;
  try {
    storePublication = runUpstreamStorePublicationProof(formalDir, api);
  } catch (error) {
    storePublication = {
      elapsedMs: 0,
      error: error instanceof Error ? error.message : String(error),
      pass: false,
    };
  }

  return {
    conformance,
    elapsedMs: Math.round(performance.now() - t0),
    pass:
      profiles.every((p) => p.pass) &&
      conformance.every((c) => c.pass) &&
      storePublication.pass,
    profiles,
    storePublication,
  };
}
