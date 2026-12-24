# Plate pricing

Canonical: https://beta.platejs.org/pricing.md (HTML: https://beta.platejs.org/pricing). Cited comparison (2026-12-17): https://beta.platejs.org/docs/comparison (.md). `platejs@54` beta until GA; upgrade with `plate-upgrade`.

## Plans

| Plan | Price & terms | Included |
| --- | --- | --- |
| **Free** | `$0` (MIT) | `platejs` packages, plugins, codecs, AI, sync, E2EE, `@plate/*` UI. |
| **Pro** | `$1,490/yr` (`$124/mo` equiv, excl. VAT); 1 org, unlimited devs & apps, no monthly plan, perpetual fallback, zero hosting | 3 web templates (Space, Paper, Agent), Early preview Space desktop/mobile, 4 skills, 20 `@plate-pro/*` modules (16 Playwright suites). |
| **Business** | `$4,990/yr` (`$416/mo` equiv, excl. VAT); +Pro, annual invoice/PO, no monthly plan, async default (optional 15-min diligence call) | 4 `@plate-business/*` packs, hardening skill, `plate verify` CI (6 suites, 37 available security checks across 4 packs). |
| **Enterprise / OEM** | `Custom` (async default; optional 15-min diligence call) | OEM redistribution, multi-entity, Net-30/MSA/DPA, LTS, Slack SLA, air-gapped verify (`zbeyens@udecode.dev`). |

**20 `@plate-pro/*`:** `collab-do`, `doc-share`, `workspace-graph`, `agent-starter`, `agent-runtime`, `workspace-ai`, `deep-research`, `live-blocks`, `mcp-apps`, `database-block`, `board-workspace`, `docs-press`, `deck`, `doc-voice`, `governance`, `legal-redlines`, `vault-git`, `connectors`, `mobile-sync`, `playwright-suite`.

**4 `@plate-business/*`:** `@plate-business/security-kernel`, `@plate-business/agent-security`, `@plate-business/records-security`, `@plate-business/compliance-pdf`.

**Checkout, guarantee & cure:** Email checkout via `zbeyens@udecode.dev` until card opens; Business PO: https://beta.platejs.org/pricing#business-invoice. Non-refundable once provisioned, except our 14-day documented supported-stack guarantee (`platejs@54`, `React >=19.2`, `Tailwind v4`, `Node 22+`, `Next.js 16`/`TanStack Start`, `Cloudflare`/`Vercel`, `Expo SDK 58`) and 7-day non-delivery remedy. Curable license breaches have a 30-day written notice-and-cure period; good-faith disputes keep perpetual fallback on paid builds.

**Security proof:** Printable sheet: https://beta.platejs.org/security. 37-check table: https://beta.platejs.org/docs/business/verify#complete-37-check-coverage-table. Live Red PR #1: https://github.com/udecode/plate-verify-demo/pull/1. Supports internal controls; does not certify compliance.

**Account & Founding Plus:** Google-only managers complete email checkout and manage API keys, billing, and GitHub invites at https://beta.platejs.org/account. Founding Plus: Personal (€299, 1 seat + $299 Yr-1 Pro credit) and Teams (€799, unlimited org devs) keep lifetime Pro, legacy client rights, and 20% off Business.

## CLI (`PLATE_API_KEY`)

```bash
npx shadcn@latest add @plate-pro/<module>
npx @platejs/cli@beta sync @plate-pro/<module>
npx @platejs/cli@beta skills sync --registry https://api.platejs.org/skills/pro --token-env PLATE_API_KEY
PLATE_VERIFY_KEY=$PLATE_API_KEY npx @platejs/cli@beta verify --suite auto
```

## Comparison (2026-12-17)

| Editor | Engine & license | Pricing & limits | Best fit |
| --- | --- | --- | --- |
| **Plate** | Immutable-JSON, MIT | MIT core; zero hosting; Pro `$1,490/yr`, Business `$4,990/yr` (unlimited apps, perpetual fallback) | React + shadcn/Tailwind, owned UI, MIT sync/AI/codecs |
| **Tiptap** | ProseMirror, MIT | Tracked Changes & AI custom; `$588/yr` to `$11,988/yr`; extra dev `$39/dev/mo` annual | Vue/Svelte/Vanilla or managed Tiptap Cloud |
| **Lexical** | Meta, MIT | Free MIT (`@lexical/markdown`, `@lexical/yjs`) | Bespoke UI, sync, pagination, DOCX from scratch |
| **Slate** | JSON tree, MIT | Free MIT | Legacy Slate 0.x or tiny React editors |
| **TinyMCE** | HTML, GPL-2.0+ | Free (1k loads/mo); `$79/mo` to `$145/mo` annual | Iframe CSS isolation, legacy non-React CMS |
| **CKEditor 5** | MVC, GPL-2.0+ | Free (1k loads); `$144/mo` to `$289/mo` annual + add-ons | Non-React enterprise CMS needing vendor LTS |
| **BlockNote** | ProseMirror, MPL-2.0 / GPL-3.0 XL | Business `$2,340/yr` (XL: 1 application per commercial license) | Quick Notion-style React editor within 1-app cap |
| **Quill** | Delta, BSD-3 | Free BSD-3 | Lightweight comments and forms |
| **SuperDoc** | Proprietary DOCX, AGPL-3.0 | Business `$6,000/yr` (1 product) | In-place OOXML XML editing (shapes, SmartArt) |

**Sync:** Liveblocks steps from `$0` (500 rooms) and `$300/yr` (1k rooms) to `$6,000/yr` Team + metered collab min; Plate ships MIT `platejs/sync`.
