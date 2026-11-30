---
'plitejs': patch
---

Remove unreachable `projection`, `policy`, `ComparisonEvidence`, `ComparisonSnapshot.fingerprint`, `ComparisonCorrespondence.id`, and dead lineage diagnostic codes (`expired-lineage`, `identity-hint-rejected`, `incompatible-schema`) from `plitejs/diff`, and validate snapshot payloads directly in `editor.api.authored.proposeComparison`.

**Migration:** Remove `projection` from `compare(...)` calls (project authored documents first with `projectAuthoredDocument` from `plitejs/authored`) and stop reading `comparison.policy`, `snapshot.projection`, `snapshot.fingerprint`, `change.evidence`, `correspondence.evidence`, or `correspondence.id`.
