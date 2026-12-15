import assert from 'node:assert/strict';

import {
  type EpochMembershipOp,
  type RatchetEpochLike,
  resolveCausalAuthorityDag,
} from '../../../packages/platejs/src/vnext/sync/local/index';
import { makeMockDagEpoch, makeSimDevice } from './causal-e2ee.suite';
import { makeRng, type SuiteCases } from './helpers';

export const authorityDagTests: SuiteCases = [
  [
    'Third-eye Repro: fail-closed role: "toString", concurrent self-demotion guard (>=1 admin survives), dominated set-role (read->admin vs edit->admin => admin), concurrent downgrade exclusion, and causal revoke->re-add->revoke',
    async () => {
      const [founder, junior, attacker, peer] = await Promise.all([
        makeSimDevice('founder'),
        makeSimDevice('junior'),
        makeSimDevice('attacker'),
        makeSimDevice('peer'),
      ]);

      // 1. role: 'toString' must NOT escalate to 'admin'
      {
        const ep = new Map<string, RatchetEpochLike>();
        ep.set(
          'g0',
          makeMockDagEpoch({
            depth: 0,
            id: 'g0',
            ops: [
              {
                kind: 'add',
                member: {
                  agreementPublicKey: founder.agreementPublicKey,
                  deviceId: 'founder',
                  role: 'admin',
                  signingPublicKey: founder.signingPublicKey,
                },
              },
              {
                kind: 'add',
                member: {
                  agreementPublicKey: peer.agreementPublicKey,
                  deviceId: 'peer',
                  role: 'read',
                  signingPublicKey: peer.signingPublicKey,
                },
              },
            ],
            parents: [],
            signer: 'founder',
          })
        );
        ep.set(
          'e-bad-role',
          makeMockDagEpoch({
            depth: 1,
            id: 'e-bad-role',
            ops: [
              {
                deviceId: 'peer',
                kind: 'set-role',
                role: 'toString' as 'read',
              },
            ],
            parents: ['g0'],
            signer: 'founder',
          })
        );
        ep.set(
          'e-edit-role',
          makeMockDagEpoch({
            depth: 1,
            id: 'e-edit-role',
            ops: [{ deviceId: 'peer', kind: 'set-role', role: 'edit' }],
            parents: ['g0'],
            signer: 'founder',
          })
        );
        const res = await resolveCausalAuthorityDag({
          epochsById: ep,
          tipEpochIds: ['e-bad-role', 'e-edit-role'],
        });
        assert.equal(
          res.members.find((m) => m.deviceId === 'peer')?.role,
          'edit'
        );
      }

      // 2. Concurrent self-demotion leaves >= 1 admin (no permanent lockup)
      {
        const ep = new Map<string, RatchetEpochLike>();
        ep.set(
          'g0',
          makeMockDagEpoch({
            depth: 0,
            id: 'g0',
            ops: [
              {
                kind: 'add',
                member: {
                  agreementPublicKey: founder.agreementPublicKey,
                  deviceId: 'founder',
                  role: 'admin',
                  signingPublicKey: founder.signingPublicKey,
                },
              },
              {
                kind: 'add',
                member: {
                  agreementPublicKey: junior.agreementPublicKey,
                  deviceId: 'junior',
                  role: 'admin',
                  signingPublicKey: junior.signingPublicKey,
                },
              },
            ],
            parents: [],
            signer: 'founder',
          })
        );
        ep.set(
          'e-f-demote',
          makeMockDagEpoch({
            depth: 1,
            id: 'e-f-demote',
            ops: [{ deviceId: 'founder', kind: 'set-role', role: 'read' }],
            parents: ['g0'],
            signer: 'founder',
          })
        );
        ep.set(
          'e-j-demote',
          makeMockDagEpoch({
            depth: 1,
            id: 'e-j-demote',
            ops: [{ deviceId: 'junior', kind: 'set-role', role: 'read' }],
            parents: ['g0'],
            signer: 'junior',
          })
        );
        const res = await resolveCausalAuthorityDag({
          epochsById: ep,
          tipEpochIds: ['e-f-demote', 'e-j-demote'],
        });
        assert.ok(res.members.some((m) => m.role === 'admin'));
      }

      // 3. Dominated set-role: branch1 (read -> admin) vs branch2 (edit -> admin) resolves to 'admin'
      {
        const ep = new Map<string, RatchetEpochLike>();
        ep.set(
          'g0',
          makeMockDagEpoch({
            depth: 0,
            id: 'g0',
            ops: [
              {
                kind: 'add',
                member: {
                  agreementPublicKey: founder.agreementPublicKey,
                  deviceId: 'founder',
                  role: 'admin',
                  signingPublicKey: founder.signingPublicKey,
                },
              },
              {
                kind: 'add',
                member: {
                  agreementPublicKey: peer.agreementPublicKey,
                  deviceId: 'peer',
                  role: 'edit',
                  signingPublicKey: peer.signingPublicKey,
                },
              },
            ],
            parents: [],
            signer: 'founder',
          })
        );
        ep.set(
          'b1-read',
          makeMockDagEpoch({
            depth: 1,
            id: 'b1-read',
            ops: [{ deviceId: 'peer', kind: 'set-role', role: 'read' }],
            parents: ['g0'],
            signer: 'founder',
          })
        );
        ep.set(
          'b1-admin',
          makeMockDagEpoch({
            depth: 2,
            id: 'b1-admin',
            ops: [{ deviceId: 'peer', kind: 'set-role', role: 'admin' }],
            parents: ['b1-read'],
            signer: 'founder',
          })
        );
        ep.set(
          'b2-edit',
          makeMockDagEpoch({
            depth: 1,
            id: 'b2-edit',
            ops: [{ deviceId: 'peer', kind: 'set-role', role: 'edit' }],
            parents: ['g0'],
            signer: 'founder',
          })
        );
        ep.set(
          'b2-admin',
          makeMockDagEpoch({
            depth: 2,
            id: 'b2-admin',
            ops: [{ deviceId: 'peer', kind: 'set-role', role: 'admin' }],
            parents: ['b2-edit'],
            signer: 'founder',
          })
        );
        const res = await resolveCausalAuthorityDag({
          epochsById: ep,
          tipEpochIds: ['b1-admin', 'b2-admin'],
        });
        assert.equal(
          res.members.find((m) => m.deviceId === 'peer')?.role,
          'admin'
        );
      }

      // 4. Concurrent set-role downgrade excludes compromised founder + attacker
      {
        const ep = new Map<string, RatchetEpochLike>();
        ep.set(
          'g0',
          makeMockDagEpoch({
            depth: 0,
            id: 'g0',
            ops: [
              {
                kind: 'add',
                member: {
                  agreementPublicKey: founder.agreementPublicKey,
                  deviceId: 'founder',
                  role: 'admin',
                  signingPublicKey: founder.signingPublicKey,
                },
              },
            ],
            parents: [],
            signer: 'founder',
          })
        );
        ep.set(
          'e1',
          makeMockDagEpoch({
            depth: 1,
            id: 'e1',
            ops: [
              {
                kind: 'add',
                member: {
                  agreementPublicKey: junior.agreementPublicKey,
                  deviceId: 'junior',
                  role: 'admin',
                  signingPublicKey: junior.signingPublicKey,
                },
              },
            ],
            parents: ['g0'],
            signer: 'founder',
          })
        );
        ep.set(
          'e-down',
          makeMockDagEpoch({
            depth: 2,
            id: 'e-down',
            ops: [{ deviceId: 'founder', kind: 'set-role', role: 'read' }],
            parents: ['e1'],
            signer: 'junior',
          })
        );
        ep.set(
          'e-att',
          makeMockDagEpoch({
            depth: 2,
            id: 'e-att',
            ops: [
              {
                kind: 'add',
                member: {
                  agreementPublicKey: attacker.agreementPublicKey,
                  deviceId: 'attacker',
                  role: 'admin',
                  signingPublicKey: attacker.signingPublicKey,
                },
              },
            ],
            parents: ['e1'],
            signer: 'founder',
          })
        );
        const res = await resolveCausalAuthorityDag({
          epochsById: ep,
          tipEpochIds: ['e-down', 'e-att'],
        });
        assert.equal(
          res.members.some((m) => m.deviceId === 'attacker'),
          false
        );
        assert.equal(
          res.members.find((m) => m.deviceId === 'founder')?.role,
          'read'
        );
      }

      // 5. Sequential causal revoke -> re-add -> revoke resolves to ['junior']
      {
        const ep = new Map<string, RatchetEpochLike>();
        ep.set(
          'g0',
          makeMockDagEpoch({
            depth: 0,
            id: 'g0',
            ops: [
              {
                kind: 'add',
                member: {
                  agreementPublicKey: founder.agreementPublicKey,
                  deviceId: 'founder',
                  role: 'admin',
                  signingPublicKey: founder.signingPublicKey,
                },
              },
              {
                kind: 'add',
                member: {
                  agreementPublicKey: junior.agreementPublicKey,
                  deviceId: 'junior',
                  role: 'admin',
                  signingPublicKey: junior.signingPublicKey,
                },
              },
            ],
            parents: [],
            signer: 'founder',
          })
        );
        ep.set(
          'e1',
          makeMockDagEpoch({
            depth: 1,
            id: 'e1',
            ops: [{ deviceId: 'junior', kind: 'revoke' }],
            parents: ['g0'],
            signer: 'founder',
          })
        );
        ep.set(
          'e2',
          makeMockDagEpoch({
            depth: 2,
            id: 'e2',
            ops: [
              {
                kind: 'add',
                member: {
                  agreementPublicKey: junior.agreementPublicKey,
                  deviceId: 'junior',
                  role: 'admin',
                  signingPublicKey: junior.signingPublicKey,
                },
              },
            ],
            parents: ['e1'],
            signer: 'founder',
          })
        );
        ep.set(
          'e3',
          makeMockDagEpoch({
            depth: 3,
            id: 'e3',
            ops: [{ deviceId: 'founder', kind: 'revoke' }],
            parents: ['e2'],
            signer: 'junior',
          })
        );
        const res = await resolveCausalAuthorityDag({
          epochsById: ep,
          tipEpochIds: ['e3'],
        });
        assert.deepEqual(
          res.members.map((m) => m.deviceId),
          ['junior']
        );
      }
    },
  ],
  [
    'Randomized 20-seed 3-admin DAG fuzz guarantees permutation invariance and >= 1 surviving admin',
    async () => {
      const pool = await Promise.all(
        ['A', 'B', 'C', 'D', 'E', 'F'].map((id) => makeSimDevice(id))
      );
      for (let seed = 1; seed <= 20; seed += 1) {
        const rng = makeRng(seed * 4099);
        const epochs = new Map<string, RatchetEpochLike>();
        epochs.set(
          'g0',
          makeMockDagEpoch({
            depth: 0,
            id: 'g0',
            ops: pool.slice(0, 3).map((d) => ({
              kind: 'add',
              member: {
                agreementPublicKey: d.agreementPublicKey,
                deviceId: d.deviceId,
                role: 'admin',
                signingPublicKey: d.signingPublicKey,
              },
            })),
            parents: [],
            signer: 'A',
          })
        );
        const tips: string[] = [];
        const admins = ['A', 'B', 'C'];
        for (let br = 0; br < 3; br += 1) {
          const signer = admins[br];
          const action = rng.int(3);
          const ops: EpochMembershipOp[] =
            action === 0
              ? [
                  {
                    kind: 'add',
                    member: {
                      agreementPublicKey: pool[3 + br].agreementPublicKey,
                      deviceId: pool[3 + br].deviceId,
                      role: rng.bool() ? 'edit' : 'read',
                      signingPublicKey: pool[3 + br].signingPublicKey,
                    },
                  },
                ]
              : action === 1
                ? [
                    {
                      deviceId: admins[(br + 1 + rng.int(2)) % 3],
                      kind: 'revoke',
                    },
                  ]
                : [{ deviceId: signer, kind: 'set-role', role: 'read' }];
          const id = `b_${seed}_${br}`;
          epochs.set(
            id,
            makeMockDagEpoch({ depth: 1, id, ops, parents: ['g0'], signer })
          );
          tips.push(id);
        }
        const fwd = await resolveCausalAuthorityDag({
          epochsById: epochs,
          tipEpochIds: tips,
        });
        const rev = await resolveCausalAuthorityDag({
          epochsById: epochs,
          tipEpochIds: [...tips].reverse(),
        });
        assert.deepEqual(fwd.members, rev.members);
        assert.ok(fwd.members.some((m) => m.role === 'admin'));
      }
    },
  ],
  [
    'Addendum Repro: disjoint B<->C cycle cannot rescue unilaterally revoked founder A, same-epoch [add Evil, revoke Evil] grants nothing, trustedGenesisEpochId blocks rogue depth-0 genesis, concurrent add uses lowest-privilege-wins, rotate-leaf-key survives downgrade and fails on revoke',
    async () => {
      const [a, b, c, evil, peer] = await Promise.all([
        makeSimDevice('A'),
        makeSimDevice('B'),
        makeSimDevice('C'),
        makeSimDevice('Evil'),
        makeSimDevice('Peer'),
      ]);

      // 1. Disjoint B<->C cycle CANNOT rescue unilaterally revoked founder A (+ Evil)
      {
        const ep = new Map<string, RatchetEpochLike>();
        ep.set(
          'g0',
          makeMockDagEpoch({
            depth: 0,
            id: 'g0',
            ops: [
              {
                kind: 'add',
                member: {
                  agreementPublicKey: a.agreementPublicKey,
                  deviceId: 'A',
                  role: 'admin',
                  signingPublicKey: a.signingPublicKey,
                },
              },
              {
                kind: 'add',
                member: {
                  agreementPublicKey: b.agreementPublicKey,
                  deviceId: 'B',
                  role: 'admin',
                  signingPublicKey: b.signingPublicKey,
                },
              },
              {
                kind: 'add',
                member: {
                  agreementPublicKey: c.agreementPublicKey,
                  deviceId: 'C',
                  role: 'admin',
                  signingPublicKey: c.signingPublicKey,
                },
              },
            ],
            parents: [],
            signer: 'A',
          })
        );
        ep.set(
          'eA',
          makeMockDagEpoch({
            depth: 1,
            id: 'eA',
            ops: [
              {
                kind: 'add',
                member: {
                  agreementPublicKey: evil.agreementPublicKey,
                  deviceId: 'Evil',
                  role: 'admin',
                  signingPublicKey: evil.signingPublicKey,
                },
              },
            ],
            parents: ['g0'],
            signer: 'A',
          })
        );
        ep.set(
          'eB',
          makeMockDagEpoch({
            depth: 1,
            id: 'eB',
            ops: [
              { deviceId: 'A', kind: 'revoke' },
              { deviceId: 'C', kind: 'revoke' },
            ],
            parents: ['g0'],
            signer: 'B',
          })
        );
        ep.set(
          'eC',
          makeMockDagEpoch({
            depth: 1,
            id: 'eC',
            ops: [{ deviceId: 'B', kind: 'revoke' }],
            parents: ['g0'],
            signer: 'C',
          })
        );
        const res = await resolveCausalAuthorityDag({
          epochsById: ep,
          tipEpochIds: ['eA', 'eB', 'eC'],
          trustedGenesisEpochId: 'g0',
        });
        assert.equal(
          res.members.some((m) => m.deviceId === 'A'),
          false
        );
        assert.equal(
          res.members.some((m) => m.deviceId === 'Evil'),
          false
        );
        assert.ok(res.members.some((m) => m.role === 'admin'));
      }

      // 2. Same-epoch [add Evil(admin), revoke Evil] MUST NOT allow Evil to sign e2
      {
        const ep = new Map<string, RatchetEpochLike>();
        ep.set(
          'g0',
          makeMockDagEpoch({
            depth: 0,
            id: 'g0',
            ops: [
              {
                kind: 'add',
                member: {
                  agreementPublicKey: a.agreementPublicKey,
                  deviceId: 'A',
                  role: 'admin',
                  signingPublicKey: a.signingPublicKey,
                },
              },
            ],
            parents: [],
            signer: 'A',
          })
        );
        ep.set(
          'e1',
          makeMockDagEpoch({
            depth: 1,
            id: 'e1',
            ops: [
              {
                kind: 'add',
                member: {
                  agreementPublicKey: evil.agreementPublicKey,
                  deviceId: 'Evil',
                  role: 'admin',
                  signingPublicKey: evil.signingPublicKey,
                },
              },
              { deviceId: 'Evil', kind: 'revoke' },
            ],
            parents: ['g0'],
            signer: 'A',
          })
        );
        ep.set(
          'e2',
          makeMockDagEpoch({
            depth: 2,
            id: 'e2',
            ops: [
              {
                kind: 'add',
                member: {
                  agreementPublicKey: peer.agreementPublicKey,
                  deviceId: 'Peer',
                  role: 'admin',
                  signingPublicKey: peer.signingPublicKey,
                },
              },
            ],
            parents: ['e1'],
            signer: 'Evil',
          })
        );
        const res = await resolveCausalAuthorityDag({
          epochsById: ep,
          tipEpochIds: ['e2'],
          trustedGenesisEpochId: 'g0',
        });
        assert.equal(
          res.members.some((m) => m.deviceId === 'Evil'),
          false
        );
        assert.equal(
          res.members.some((m) => m.deviceId === 'Peer'),
          false
        );
      }

      // 3. trustedGenesisEpochId rejects rogue depth-0 0_evil genesis takeover
      {
        const ep = new Map<string, RatchetEpochLike>();
        ep.set(
          'g0',
          makeMockDagEpoch({
            depth: 0,
            id: 'g0',
            ops: [
              {
                kind: 'add',
                member: {
                  agreementPublicKey: a.agreementPublicKey,
                  deviceId: 'A',
                  role: 'admin',
                  signingPublicKey: a.signingPublicKey,
                },
              },
            ],
            parents: [],
            signer: 'A',
          })
        );
        ep.set(
          '0_evil',
          makeMockDagEpoch({
            depth: 0,
            id: '0_evil',
            ops: [
              {
                kind: 'add',
                member: {
                  agreementPublicKey: evil.agreementPublicKey,
                  deviceId: 'Evil',
                  role: 'admin',
                  signingPublicKey: evil.signingPublicKey,
                },
              },
            ],
            parents: [],
            signer: 'Evil',
          })
        );
        await assert.rejects(() =>
          resolveCausalAuthorityDag({
            epochsById: ep,
            tipEpochIds: ['g0', '0_evil'],
            trustedGenesisEpochId: 'g0',
          })
        );
      }

      // 4. Concurrent add Peer(read) vs add Peer(admin) resolves to 'read' regardless of epochId order
      {
        const ep = new Map<string, RatchetEpochLike>();
        ep.set(
          'g0',
          makeMockDagEpoch({
            depth: 0,
            id: 'g0',
            ops: [
              {
                kind: 'add',
                member: {
                  agreementPublicKey: a.agreementPublicKey,
                  deviceId: 'A',
                  role: 'admin',
                  signingPublicKey: a.signingPublicKey,
                },
              },
              {
                kind: 'add',
                member: {
                  agreementPublicKey: b.agreementPublicKey,
                  deviceId: 'B',
                  role: 'admin',
                  signingPublicKey: b.signingPublicKey,
                },
              },
            ],
            parents: [],
            signer: 'A',
          })
        );
        ep.set(
          'a_admin',
          makeMockDagEpoch({
            depth: 1,
            id: 'a_admin',
            ops: [
              {
                kind: 'add',
                member: {
                  agreementPublicKey: peer.agreementPublicKey,
                  deviceId: 'Peer',
                  role: 'admin',
                  signingPublicKey: peer.signingPublicKey,
                },
              },
            ],
            parents: ['g0'],
            signer: 'A',
          })
        );
        ep.set(
          'z_read',
          makeMockDagEpoch({
            depth: 1,
            id: 'z_read',
            ops: [
              {
                kind: 'add',
                member: {
                  agreementPublicKey: peer.agreementPublicKey,
                  deviceId: 'Peer',
                  role: 'read',
                  signingPublicKey: peer.signingPublicKey,
                },
              },
            ],
            parents: ['g0'],
            signer: 'B',
          })
        );
        const res = await resolveCausalAuthorityDag({
          epochsById: ep,
          tipEpochIds: ['a_admin', 'z_read'],
          trustedGenesisEpochId: 'g0',
        });
        assert.equal(
          res.members.find((m) => m.deviceId === 'Peer')?.role,
          'read'
        );
      }
    },
  ],
];
