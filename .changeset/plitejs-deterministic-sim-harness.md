---
'plitejs': patch
---

Add deterministic simulation and counterexample-shrinking primitives: export `createSimRng` and `shrinkCounterexample` from `plitejs/testing`, add `plitejs/testing/sim` (`createSimClock`, `createSimNetwork`, `createSimStorage`, `createSimSyncStorage`, `runSimulation`, `replaySimulation`, `convergenceOracle`, `projectionNonInterferenceOracle`, `noSilentLossOracle`), and add `SyncClock` injection across `SyncServer`, `createMultiTabCoordinator`, `localSync`, and `createMemoryLocks` in `plitejs/sync`
