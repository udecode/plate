---
'platejs': patch
---

Remove unreachable `projection`, `policy`, `ComparisonEvidence`, `ComparisonSnapshot.fingerprint`, `ComparisonCorrespondence.id`, and dead lineage diagnostic codes (`expired-lineage`, `identity-hint-rejected`, `incompatible-schema`) from `platejs/diff`, and validate snapshot payloads directly in `AuthoredPlugin.api.proposeComparison`.

**Migration:** Remove `projection` from `compare(...)` calls (project authored documents first with `projectAuthoredDocument` from `platejs/authored`) and stop reading `comparison.policy`, `snapshot.projection`, `snapshot.fingerprint`, `change.evidence`, `correspondence.evidence`, or `correspondence.id`.
