# Plate pricing (Free, Pro, Business, and Enterprise)

Canonical pricing: https://beta.platejs.org/pricing.md (HTML: https://beta.platejs.org/pricing). Full cited comparison (checked 2026-12-17): https://beta.platejs.org/docs/comparison (.md: https://beta.platejs.org/docs/comparison.md).

> **v54 beta:** Pro and Business build on `platejs@54` beta; minor breaking changes are possible until `54.0.0` GA. Keep apps current with `plate-upgrade`.

## Plans

| Plan | Price & terms | Included |
| --- | --- | --- |
| **Free** | `$0` (MIT forever) | All `platejs` packages, plugins, codecs, AI, self-hosted sync, E2EE, and copied `@plate/*` UI. |
| **Pro** | `$1,490/yr` (`$124/mo` equiv, excl. VAT); 1 org, unlimited devs & own apps, no monthly plan, perpetual fallback, zero hosting | 3 web templates (Space, Paper, and Plate Agent on Next.js 16 and AI SDK v7), Early preview Space desktop & mobile companions, 4 deploy and upgrade skills, 20 `@plate-pro/*` modules (including 16 Playwright suites). |
| **Business** | `$4,990/yr` (`$416/mo` equiv, excl. VAT); includes Pro, annual invoice/PO, no monthly plan, no sales calls | 4 `@plate-business/*` packs, `plate-security-hardening` skill, `plate verify` CI (6 verification suites, 34 available security checks across 4 packs). |
| **Enterprise / OEM** | `Custom` (async procurement, no sales calls) | OEM redistribution, multi-entity, Net-30/MSA/DPA, LTS, Slack SLA, air-gapped verify (`zbeyens@udecode.dev`). |

**20 `@plate-pro/*` modules:** `collab-do`, `doc-share`, `workspace-graph`, `agent-starter`, `agent-runtime`, `workspace-ai`, `deep-research`, `live-blocks`, `mcp-apps`, `database-block`, `board-workspace`, `docs-press`, `deck`, `doc-voice`, `governance`, `legal-redlines`, `vault-git`, `connectors`, `mobile-sync`, `playwright-suite`.

**4 `@plate-business/*` packs:** `@plate-business/security-kernel`, `@plate-business/agent-security`, `@plate-business/records-security`, `@plate-business/compliance-pdf`.

**Checkout:** until card checkout opens, Pro and Business orders go by email to `zbeyens@udecode.dev`. Business can prepay by annual invoice and PO: https://beta.platejs.org/pricing#business-invoice. Pro is non-refundable once provisioned.

**Account & Founding Plus:** Google-only managers can subscribe without GitHub, mint `pk_plate_*`, and invite devs at https://beta.platejs.org/account. Founding Plus buyers keep lifetime Pro and 20% off Business.

## CLI (set `PLATE_API_KEY`)

```bash
npx shadcn@latest add @plate-pro/<module>
npx @platejs/cli@beta sync @plate-pro/<module>
# Use /skills/business for the Business skill
npx @platejs/cli@beta skills sync --registry https://api.platejs.org/skills/pro --token-env PLATE_API_KEY
PLATE_VERIFY_KEY=$PLATE_API_KEY npx @platejs/cli@beta verify --suite auto
```

## Editor comparison (checked 2026-12-17)

| Editor | Engine & license | Pricing & limits | Best fit |
| --- | --- | --- | --- |
| **Plate** | Immutable-JSON, MIT | MIT core; zero hosting; Pro `$1,490/yr`, Business `$4,990/yr` (unlimited own apps, perpetual fallback) | React + shadcn/Tailwind apps wanting owned UI and MIT sync/AI/codecs |
| **Tiptap** | ProseMirror, MIT | Tracked Changes & AI are custom add-ons; `$588/yr` to `$11,988/yr`; extra dev `$39/dev/mo` annual | Vue/Svelte/Vanilla apps or managed Tiptap Cloud |
| **Lexical** | Meta, MIT | Free MIT (`@lexical/markdown`, `@lexical/yjs`) | Bespoke UI, sync, pagination, and DOCX built from scratch |
| **Slate** | JSON tree, MIT | Free MIT | Existing Slate 0.x apps or tiny bespoke React editors |
| **TinyMCE** | HTML engine, GPL-2.0+ | Free (1k loads/mo); `$79/mo` to `$145/mo` annual | Iframe CSS isolation and legacy non-React CMSs |
| **CKEditor 5** | MVC, GPL-2.0+ | Free (1k loads, watermark); `$144/mo` to `$289/mo` annual + add-ons | Non-React enterprise CMS builds needing vendor LTS |
| **BlockNote** | ProseMirror + Tiptap, MPL-2.0 / GPL-3.0 XL | Business `$2,340/yr` (XL: 1 application per commercial license) | Quick Notion-style React editor when a 1-app XL cap fits |
| **Quill** | Parchment + Delta, BSD-3 | Free BSD-3 | Lightweight formatted inputs (comments, forms) |
| **SuperDoc** | Proprietary DOCX + Vue/ProseMirror, AGPL-3.0 | Business `$6,000/yr` (1 product) | In-place OOXML XML editing (shapes, SmartArt) |

**Sync trade-off:** Liveblocks (hosted backend for Tiptap/Lexical) jumps from `$0` Free (500 rooms) and `$300/yr` Pro (1k rooms) to `$6,000/yr` Team + metered collab minutes. Plate ships MIT `platejs/sync` with zero room metering.
