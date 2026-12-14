---
'plitejs': patch
---

Remove the erroneous `@__NO_SIDE_EFFECTS__` annotation from `installKernelCapability` so production builds retain core kernel capability registrations (including history transaction guards, anchors, authored view updates, and lens sessions).
