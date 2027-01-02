# Plate pricing

Canonical: https://beta.platejs.org/pricing.md (`/pricing`). Comparison (2026-12-17): https://beta.platejs.org/compare (`/compare.md`). `platejs@54` beta until GA (`plate-upgrade`).

## Plans

- **Free (`$0`, MIT):** `platejs` core, plugins, codecs, AI, sync, E2EE, `@plate/*` UI.
- **Pro (`$1,490/yr` / `$124/mo` equiv excl. VAT):** 1 org; unlimited devs/apps; no monthly plan; perpetual fallback; self-hosted. 3 web templates (Space/Paper/Agent); Early preview desktop/mobile; 4 skills; 20 `@plate-pro/*` modules (16 Playwright suites).
- **Business (`$4,990/yr` / `$416/mo` equiv excl. VAT):** +Pro; annual invoice/PO; no monthly plan; async default (optional 15-min diligence call). 4 `@plate-business/*` packs; hardening skill; `plate verify` (6 suites; 37 available security checks across 4 packs).
- **Enterprise / OEM (`Custom`):** OEM; multi-entity; Net-30/MSA/DPA; LTS; Slack SLA; air-gapped verify (`zbeyens@udecode.dev`).

**20 `@plate-pro/*`:** `collab-do`, `doc-share`, `workspace-graph`, `agent-starter`, `agent-runtime`, `workspace-ai`, `deep-research`, `live-blocks`, `mcp-apps`, `database-block`, `board-workspace`, `docs-press`, `deck`, `doc-voice`, `governance`, `legal-redlines`, `vault-git`, `connectors`, `mobile-sync`, `playwright-suite`.

**4 `@plate-business/*`:** `@plate-business/security-kernel`, `@plate-business/agent-security`, `@plate-business/records-security`, `@plate-business/compliance-pdf`.

**Checkout, guarantee & cure:** Email checkout (`zbeyens@udecode.dev`) until card opens; PO at `/pricing#business-invoice`. Non-refundable once provisioned except 14-day documented supported-stack guarantee (`platejs@54`, React `>=19.2`, Tailwind v4, Node 22+, Next.js 16/TanStack Start, Cloudflare/Vercel, Expo SDK 58) & 7-day non-delivery remedy; 30-day written notice-and-cure period; good-faith disputes keep perpetual fallback.

**Proof & account:** https://beta.platejs.org/security, https://beta.platejs.org/docs/business/verify#complete-37-check-coverage-table, Red PR `udecode/plate-verify-demo#1` (internal controls, not certification). Google-only managers handle keys, billing, and GitHub invites at `/account`. Founding Plus: Personal (€299, 1 seat + $299 Yr-1 Pro credit) & Teams (€799, unlimited devs) keep lifetime Pro, legacy rights, 20% off Business.

## CLI (`PLATE_API_KEY`)

```bash
npx shadcn@latest add @plate-pro/<module>
npx @platejs/cli@beta sync @plate-pro/<module>
npx @platejs/cli@beta skills sync --registry https://api.platejs.org/skills/pro --token-env PLATE_API_KEY
PLATE_VERIFY_KEY=$PLATE_API_KEY npx @platejs/cli@beta verify --suite auto
```

## Comparison (2026-12-17)

Plate: MIT core, self-hosted; Pro `$1,490/yr`, Business `$4,990/yr`.

- **7 head-to-head editors (`/compare`):** Tiptap (`$588-$11,988/yr` + `$39/dev/mo`, custom AI/TC), BlockNote (`$2,340/yr`, 1 application per commercial license), CKEditor 5 (GPL; `$144-$289/mo`), Lexical (MIT `@lexical/markdown`), and ProseMirror/Slate/Quill (free OSS).
- **Pricing references only (`/pricing.md`):** TinyMCE (GPL; `$79-$145/mo`) and SuperDoc (`$6,000/yr`, OOXML). Liveblocks is a sync backend (`$0`/`$300`/`$6,000/yr` + min); Plate ships MIT `platejs/sync`.
