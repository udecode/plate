# @platejs/math

## 53.6.0

### Minor Changes

- [#5512](https://github.com/udecode/plate/pull/5512) by [@zbeyens](https://github.com/zbeyens) –

  - Update `katex` from `0.16.22` to `0.18.4` to fix GHSA-238p-pmpm-9mq7 while preserving Node 18/20 compatibility (`commander@^8.3.0`) and existing `KatexOptions` types.
  - Remove the `@types/katex` dev dependency now that KaTeX ships bundled types.

  **Migration:** KaTeX `0.18.0` prefixed 20 internal CSS classes (`base`, `strut`, `sizing`, `newline`, `tag`, `hline`, `rule`, `stretchy`, `accent`, `overline`, `underline`, `root`, and others). Update previously copied `export-toolbar-button` or `slate-to-html` HTML export stylesheets to `katex@0.18.4`, update custom selectors or HTML sanitizer allowlists targeting KaTeX internal classes, and re-export stored HTML generated under KaTeX `0.16.x`.

## 53.3.12

### Patch Changes

- [#5120](https://github.com/udecode/plate/pull/5120) by [@zbeyens](https://github.com/zbeyens) – Preserve equation text during HTML import, normalization and rendering, including persisted numeric and boolean values. Display missing or unsupported values as empty.

## 53.0.0

## 52.3.10

### Patch Changes

- [#4897](https://github.com/udecode/plate/pull/4897) by [@zbeyens](https://github.com/zbeyens) – Fix declaration bundling by restoring the workspace `platejs` build edge during package builds

## 52.0.11

### Patch Changes

- [#4784](https://github.com/udecode/plate/pull/4784) by [@zbeyens](https://github.com/zbeyens) –
  - Fixed "Cannot find module 'react/compiler-runtime'" error for React 18 users

## 52.0.1

### Patch Changes

- [#4750](https://github.com/udecode/plate/pull/4750) by [@zbeyens](https://github.com/zbeyens) – Add React Compiler support.

## 52.0.0

### Major Changes

- [#4747](https://github.com/udecode/plate/pull/4747) by [@zbeyens](https://github.com/zbeyens) – ESM-only

## 51.1.2

### Patch Changes

- [#4732](https://github.com/udecode/plate/pull/4732) by [@zbeyens](https://github.com/zbeyens) – Format code with Biome

## 51.0.0

## 49.0.0

### Major Changes

- [#4327](https://github.com/udecode/plate/pull/4327) by [@zbeyens](https://github.com/zbeyens) –
  - Renamed all `@udecode/plate-*` packages to `@platejs/*`. Replace `@udecode/plate-` with `@platejs/` in your code.

# @udecode/plate-math

## 48.0.4

### Patch Changes

- [#4305](https://github.com/udecode/plate/pull/4305) by [@felixfeng33](https://github.com/felixfeng33) – Left and right arrow keys should exit the input field.

## 48.0.0

## 47.3.1

### Patch Changes

- [#4267](https://github.com/udecode/plate/pull/4267) by [@zbeyens](https://github.com/zbeyens) – Update deps

## 44.0.0

## 43.0.0

### Minor Changes

- [#4019](https://github.com/udecode/plate/pull/4019) by [@zbeyens](https://github.com/zbeyens) – Upgrade dependencies to latest

## 42.0.0

## 41.0.11

### Patch Changes

- [#3923](https://github.com/udecode/plate/pull/3923) by [@wststone](https://github.com/wststone) – fix: equation input undo history not working.

## 41.0.4

### Patch Changes

- [`ddaa89a49075c341cdf7dde57a549435daa1845e`](https://github.com/udecode/plate/commit/ddaa89a49075c341cdf7dde57a549435daa1845e) by [@felixfeng33](https://github.com/felixfeng33) – Missing export

## 41.0.3

### Patch Changes

- [#3888](https://github.com/udecode/plate/pull/3888) by [@felixfeng33](https://github.com/felixfeng33) – Add `getEquationHtml`

## 41.0.0

## 40.3.3

### Patch Changes

- [#3852](https://github.com/udecode/plate/pull/3852) by [@wststone](https://github.com/wststone) – Fixes #3851

## 40.0.0

## 39.2.0

### Minor Changes

- [#3644](https://github.com/udecode/plate/pull/3644) by [@felixfeng33](https://github.com/felixfeng33) – Add `editor.tf.insert.equation`, `editor.tf.insert.inlineEquation`

## 39.1.8

### Patch Changes

- [`52b590477c5376f871f88a862ca521d9c35149e4`](https://github.com/udecode/plate/commit/52b590477c5376f871f88a862ca521d9c35149e4) by [@zbeyens](https://github.com/zbeyens) – Prerelease 2

## 39.0.0

## 38.0.1

### Patch Changes

- [#3526](https://github.com/udecode/plate/pull/3526) by [@zbeyens](https://github.com/zbeyens) – Prefix base plugin with `Base`

## 38.0.0

## 37.0.0

### Major Changes

- [#3420](https://github.com/udecode/plate/pull/3420) by [@zbeyens](https://github.com/zbeyens) –
  - `createMathPlugin` -> `MathPlugin`

## 36.0.0

## 34.1.0

### Minor Changes

- [#3289](https://github.com/udecode/plate/pull/3289) by [@felixfeng33](https://github.com/felixfeng33) – Add `inline-equation` toolbar button

## 34.0.0

### Minor Changes

- [#3241](https://github.com/udecode/plate/pull/3241) by [@felixfeng33](https://github.com/felixfeng33) – Add `equation` and `inlineEquation` plugins.
