# @platejs/test

## 54.0.0-beta.177

## 54.0.0-beta.176

## 54.0.0-beta.175

## 54.0.0-beta.174

## 54.0.0-beta.173

## 54.0.0-beta.172

## 54.0.0-beta.171

## 54.0.0-beta.170

## 54.0.0-beta.169

## 54.0.0-beta.168

## 54.0.0-beta.167

## 54.0.0-beta.166

## 54.0.0-beta.165

### Patch Changes

- [`1dd58f2`](https://github.com/udecode/plate/commit/1dd58f2ddb9a2899d426b23e9a55b1ef687f8738) by [@zbeyens](https://github.com/zbeyens) – Make `runKernelLaws` async with explicit `KernelLawStatus` (`pass`, `fail`, `skipped`, `inconclusive`), deterministic work-unit termination bounds, `EditorArbitrary.generateBlock`, and repaired oracles across all 12 kernel laws.

## 54.0.0-beta.164

## 54.0.0-beta.163

### Patch Changes

- [`f9cec78`](https://github.com/udecode/plate/commit/f9cec78d6e28878562b4203acb55821ece940bbc) by [@natamox](https://github.com/natamox) – Export `runKernelLaws` and `ALL_KERNEL_LAWS` for universal 12-law headless kernel verification across 2-block matrices and schema-derived Swarm documents.

## 54.0.0-beta.162

## 54.0.0-beta.161

## 54.0.0-beta.160

## 54.0.0-beta.159

## 54.0.0-beta.158

## 54.0.0-beta.157

## 54.0.0-beta.156

## 54.0.0-beta.155

## 54.0.0-beta.154

### Patch Changes

- [`494a383`](https://github.com/udecode/plate/commit/494a3832436862b392677e76c018acdb295c71ba) by [@zbeyens](https://github.com/zbeyens) – Trim Playwright warm-pool, browser-ops, and clipboard round-trips in `@platejs/test`.

## 54.0.0-beta.153

## 54.0.0-beta.152

### Patch Changes

- [`bb7a713`](https://github.com/udecode/plate/commit/bb7a713c9b2015123d60626ca18a8624ac7eeb29) by [@natamox](https://github.com/natamox) – Add bounded BFS editor state-machine checker (`runBoundedStateMachineBfs` and `createEditorInteractionFsmSpec`)

## 54.0.0-beta.151

### Patch Changes

- [`a914cdd`](https://github.com/udecode/plate/commit/a914cdd69d6db115c73098542caad41546649290) by [@zbeyens](https://github.com/zbeyens) – Re-export `browserHandle`, `PHYSICS_CHECK_IDS`, `CRASH_CAPSULE_CAPACITY`, `redactUnicodeClasses`, `redactDocumentValue`, and their physics and crash-capsule types from `@platejs/test`.

## 54.0.0-beta.150

### Patch Changes

- [`92eb013`](https://github.com/udecode/plate/commit/92eb0139fbf0169fc1f38cf9327a6a744f5efefb) by [@zbeyens](https://github.com/zbeyens) – Ignore late console and page errors from unmounted warm-pool pages until the next navigation commits or remounts

## 54.0.0-beta.149

## 54.0.0-beta.148

## 54.0.0-beta.147

### Patch Changes

- [`ae242d4`](https://github.com/udecode/plate/commit/ae242d4dfe2d8ca3cbed2c9232289c08b363f5bd) by [@zbeyens](https://github.com/zbeyens) – Avoid creating unused Playwright browser contexts for tests that do not request `page` or `context` while preserving failure-state capture across active contexts.

## 54.0.0-beta.146

## 54.0.0-beta.145

## 54.0.0-beta.144

## 54.0.0-beta.143

### Patch Changes

- [`43c5e99`](https://github.com/udecode/plate/commit/43c5e99a1a20bf1a35ab8584177efb10da63a008) by [@zbeyens](https://github.com/zbeyens) – Preserve Playwright warm-pool same-route remount across non-document `page.route` stubs, reset `page.emulateMedia` without tainting the warm context, and match full route keys in `openExample` in-page remount checks.

## 54.0.0-beta.142

## 54.0.0-beta.141

## 54.0.0-beta.140

## 54.0.0-beta.139

## 54.0.0-beta.138

## 54.0.0-beta.137

## 54.0.0-beta.136

## 54.0.0-beta.135

## 54.0.0-beta.134

## 54.0.0-beta.133

## 54.0.0-beta.132

## 54.0.0-beta.131

### Patch Changes

- [`d9c9eb8`](https://github.com/udecode/plate/commit/d9c9eb8a28b54b2ff6d2f7eda01e34bec78ebf56) by [@zbeyens](https://github.com/zbeyens) – Re-enable same-route warm-pool navigation reuse when `window.__EDITOR_EXAMPLE_RESET__` is present.

## 54.0.0-beta.130

### Patch Changes

- [`6bf06fd`](https://github.com/udecode/plate/commit/6bf06fd0a8a43493a94604582f39503c037b1944) by [@zbeyens](https://github.com/zbeyens) – Reuse warm Playwright pages across same-route navigations when the page exposes a reset controller.

## 54.0.0-beta.129

### Patch Changes

- [`34d709b`](https://github.com/udecode/plate/commit/34d709bf523202e374a3e981a0b0243d27dc5af6) by [@zbeyens](https://github.com/zbeyens) – Reuse the warm Playwright CDP session for `context.newCDPSession(page)`, verify `RegExp` text and selector readiness inline during `openExample` remounts, skip redundant intermediate scenario snapshots and passing trace writes, and fix native paste tracker cleanup and lock poll interval reuse.

## 54.0.0-beta.128

## 54.0.0-beta.127

## 54.0.0-beta.126

## 54.0.0-beta.125

## 54.0.0-beta.124

## 54.0.0-beta.123

### Patch Changes

- [`5a26ec7`](https://github.com/udecode/plate/commit/5a26ec7221a4fce01157d915b61217f8aead08e9) by [@zbeyens](https://github.com/zbeyens) – Register Playwright render-profiler scripts on warm pages via removable CDP document scripts, support query-aware and cross-example in-page resets when untainted, taint warm pages on `addStyleTag` and `addScriptTag`, speed up `findTextElement` with direct handle lookups, and cache scenario undo hotkeys.

- [`197d583`](https://github.com/udecode/plate/commit/197d583838297c66c1bfb6bc81ae0abf08f011ad) by [@zbeyens](https://github.com/zbeyens) – Serialize `copyPayloadThroughNativeEvent` and `cutPayloadThroughNativeEvent` through `withExclusiveClipboardAccess` so parallel Playwright workers cannot overwrite the OS clipboard during copy/cut/paste tests.

## 54.0.0-beta.122

### Patch Changes

- [`ea74547`](https://github.com/udecode/plate/commit/ea74547abf7ca5b967037d8e6c652e282c20c46e) by [@zbeyens](https://github.com/zbeyens) – Reuse warm Playwright contexts across viewport changes and Input-only CDP sessions, support in-page example reset and dirty-pointer mouse resets, return fresh fast-poll interval arrays immune to Playwright mutation, cache the Playwright browser-ops evaluator per window with a CSS textbox root locator, and shrink clipboard lock hold time in native copy/cut capture.

## 54.0.0-beta.121

### Patch Changes

- [`8e1ad78`](https://github.com/udecode/plate/commit/8e1ad785ae0d4c4abe5411d69d0b986b93abc52a) by [@zbeyens](https://github.com/zbeyens) – Fix `@platejs/test/playwright` video recording, failure screenshot attachment, warm-page pool isolation and keying (`httpCredentials`, `proxy`, `clientCertificates`, held keys/buttons, clock/context mutators, storage teardown), collapsed `0x0` `waitForReady` visibility checks, and paste listener cleanup on prevented or timed-out pastes

## 54.0.0-beta.120

### Patch Changes

- [`72bacb5`](https://github.com/udecode/plate/commit/72bacb54d45d1bc7191db8f0827f9bce12be81ac) by [@zbeyens](https://github.com/zbeyens) – Speed up Playwright selection, focus, paste, readiness, and warm-page viewport restoration paths and make `writeClipboardHtml` plain text optional.

## 54.0.0-beta.119

## 54.0.0-beta.118

### Patch Changes

- [`9d50952`](https://github.com/udecode/plate/commit/9d50952b886fa1178349c4f3564af4c9150302d2) by [@zbeyens](https://github.com/zbeyens) – Upgrade runtime dependency `is-hotkey` to `^0.2.1`

## 54.0.0-beta.117

## 54.0.0-beta.116

## 54.0.0-beta.115

## 54.0.0-beta.114

## 54.0.0-beta.113

## 54.0.0-beta.112

## 54.0.0-beta.111

## 54.0.0-beta.110

### Patch Changes

- [`80b0230`](https://github.com/udecode/plate/commit/80b02301bb45cf785416f3f6cc07833615456e8a) by [@zbeyens](https://github.com/zbeyens) – Add optional `timeoutMs` to Playwright `clipboard.pasteText` and `clipboard.pasteHtml` and speed up warm-page teardown, scenario snapshots, and `openExample` navigation.

## 54.0.0-beta.109

## 54.0.0-beta.108

## 54.0.0-beta.107

## 54.0.0-beta.106

### Patch Changes

- [`5b4a73d`](https://github.com/udecode/plate/commit/5b4a73d9dfbfe4662fc7d4c34a2bbe1cc8b2f262) by [@zbeyens](https://github.com/zbeyens) – Remove `EditorTestRenderResult` alias from `@platejs/test/react`; use `RenderResult` from `@testing-library/react`.

## 54.0.0-beta.105

## 54.0.0-beta.104

## 54.0.0-beta.103

## 54.0.0-beta.102

## 54.0.0-beta.101

### Patch Changes

- [`74f7d77`](https://github.com/udecode/plate/commit/74f7d77469eb6aafbb4d9e2b87e002646e8196b2) by [@zbeyens](https://github.com/zbeyens) – Wait for the per-mount browser inspector when running editor scenarios with Playwright.

## 54.0.0-beta.100

### Patch Changes

- [`5c54d47`](https://github.com/udecode/plate/commit/5c54d47dd7bf524d18b5d81a84e1584eb1eebacf) by [@zbeyens](https://github.com/zbeyens) – Generate valid cell borders and column widths in seeded table documents.

## 54.0.0-beta.99

## 54.0.0-beta.98

## 54.0.0-beta.97

## 54.0.0-beta.96

## 54.0.0-beta.95

## 54.0.0-beta.94

### Patch Changes

- [`12412fe`](https://github.com/udecode/plate/commit/12412fe6589e7959e0c5cc462c0e88d8c7cd755a) by [@zbeyens](https://github.com/zbeyens) – Serialize `editor.press` clipboard shortcuts through `withExclusiveClipboardAccess` and share the clipboard lock across working directories

## 54.0.0-beta.93

## 54.0.0-beta.92

## 54.0.0-beta.91

## 54.0.0-beta.90

## 54.0.0-beta.89

## 54.0.0-beta.88

## 54.0.0-beta.87

## 54.0.0-beta.86

## 54.0.0-beta.85

## 54.0.0-beta.84

## 54.0.0-beta.83

## 54.0.0-beta.82

## 54.0.0-beta.81

## 54.0.0-beta.80

## 54.0.0-beta.79

## 54.0.0-beta.78

## 54.0.0-beta.77

## 54.0.0-beta.76

## 54.0.0-beta.75

## 54.0.0-beta.74

## 54.0.0-beta.73

## 54.0.0-beta.72

## 54.0.0-beta.71

## 54.0.0-beta.70

## 54.0.0-beta.69

## 54.0.0-beta.68

## 54.0.0-beta.67

## 54.0.0-beta.66

## 54.0.0-beta.65

## 54.0.0-beta.64

## 54.0.0-beta.63

## 54.0.0-beta.62

## 54.0.0-beta.61

## 54.0.0-beta.60

## 54.0.0-beta.59

## 54.0.0-beta.58

## 54.0.0-beta.57

## 54.0.0-beta.56

## 54.0.0-beta.55

## 54.0.0-beta.54

## 54.0.0-beta.53

## 54.0.0-beta.52

## 54.0.0-beta.51

## 54.0.0-beta.50

## 54.0.0-beta.49

## 54.0.0-beta.48

## 54.0.0-beta.47

## 54.0.0-beta.46

## 54.0.0-beta.45

## 54.0.0-beta.44

## 54.0.0-beta.43

## 54.0.0-beta.42

## 54.0.0-beta.41

## 54.0.0-beta.40

## 54.0.0-beta.39

## 54.0.0-beta.38

## 54.0.0-beta.37

## 54.0.0-beta.36

## 54.0.0-beta.35

## 54.0.0-beta.34

## 54.0.0-beta.33

## 54.0.0-beta.32

## 54.0.0-beta.31

## 54.0.0-beta.30

## 54.0.0-beta.29

## 54.0.0-beta.28

## 54.0.0-beta.27

## 54.0.0-beta.26

## 54.0.0-beta.25

## 54.0.0-beta.24

## 54.0.0-beta.23

## 54.0.0-beta.22

## 54.0.0-beta.21

## 54.0.0-beta.20

## 54.0.0-beta.19

## 54.0.0-beta.18

## 54.0.0-beta.17

## 54.0.0-beta.16

## 54.0.0-beta.15

## 54.0.0-beta.14

## 54.0.0-beta.13

### Patch Changes

- [`8bf4dd4`](https://github.com/udecode/plate/commit/8bf4dd41cae0843cf08430f5f27194bdfaf6831b) by [@zbeyens](https://github.com/zbeyens) – Add `createEditorArbitrary` for deterministic, zero-dependency document generation from a compiled `EditorSchemaContract`.

## 54.0.0-beta.12

### Patch Changes

- [`e02d156`](https://github.com/udecode/plate/commit/e02d1564a354f988ca6379878b43bdf5cb4ef9b4) by [@zbeyens](https://github.com/zbeyens) – Remove `@platejs/test/proof`, `@platejs/test/browser`, `openExampleWithOptions`, `defineBrowserFeatureContract`, and `createBrowserFeatureContractRegistry`, and export `PlaceholderShape` from `@platejs/test/playwright`.

  **Migration:** Call `openExample(page, name, options)` from `@platejs/test/playwright` instead of `openExampleWithOptions`, and import test utilities from `@platejs/test`, `@platejs/test/react`, or `@platejs/test/playwright`.

## 54.0.0-beta.11

## 54.0.0-beta.10

## 54.0.0-beta.9

## 54.0.0-beta.8

## 54.0.0-beta.7

## 54.0.0-beta.6

## 54.0.0-beta.5

### Patch Changes

- [`8bee987`](https://github.com/udecode/plate/commit/8bee9872bddd958a78546c7f723294abf3f9d123) by [@zbeyens](https://github.com/zbeyens) –
  - Fix `clipboard.pasteText` and `clipboard.pasteHtml` in `@platejs/test/playwright` to pass a paste that a later commit follows, such as a paste rule's, and to fail a paste that landed in another editor root. Use `@platejs/test` with the `platejs` release of the same version.

## 54.0.0-beta.4

## 54.0.0-beta.3

## 54.0.0-beta.2
