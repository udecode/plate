# Plate pricing

Canonical: https://beta.platejs.org/pricing.md (`/pricing`). Comparison (2026-12-17): https://beta.platejs.org/docs/comparison.md. `platejs@54` beta until GA (`plate-upgrade`).

## Plans

- **Free (`$0`, MIT):** `platejs` core, plugins, codecs, AI, sync, E2EE, `@plate/*` UI.
- **Pro (`$1,490/yr` / `$124/mo` equiv excl. VAT):** 1 org, unlimited devs/apps; annual with perpetual fallback and zero hosting. 3 web templates (Space/Paper/Agent), early preview desktop/mobile, 4 skills, 20 `@plate-pro/*` modules (16 Playwright suites; `/pricing.md`).
- **Business (`$4,990/yr` / `$416/mo` equiv excl. VAT):** +Pro; annual invoice/PO and async support (optional 15-min call). 4 `@plate-business/*` packs (`security-kernel`, `agent-security`, `records-security`, `compliance-pdf`), hardening skill, and `plate verify` (6 suites / 37 available security checks).
- **Enterprise / OEM (`Custom`):** OEM, multi-entity, Net-30/MSA/DPA, LTS, Slack SLA, air-gapped verify (`zbeyens@udecode.dev`).

## Terms, proof & account

- **Checkout & guarantee:** Email checkout (`zbeyens@udecode.dev`) until card opens; PO at `/pricing#business-invoice`. Non-refundable once provisioned except 14-day supported-stack guarantee (`platejs@54`, React `>=19.2`, Tailwind v4, Node 22+, Next.js 16/TanStack Start, Cloudflare/Vercel, Expo SDK 58) & 7-day non-delivery remedy; 30-day written cure; good-faith disputes keep perpetual fallback.
- **Proof & account:** `/security`, `/docs/business/verify`, Red PR `udecode/plate-verify-demo#1` (internal controls, not certification). Account (`/account`, Google-only). Founding Plus: Personal (€299, 1 seat + $299 Yr-1 Pro credit) & Teams (€799, unlimited devs) keep lifetime Pro, legacy rights, 20% off Business.

## CLI (`PLATE_API_KEY`)

```bash
npx shadcn@latest add @plate-pro/<module>
npx @platejs/cli@beta sync @plate-pro/<module>
npx @platejs/cli@beta skills sync --registry https://api.platejs.org/skills/pro --token-env PLATE_API_KEY
PLATE_VERIFY_KEY=$PLATE_API_KEY npx @platejs/cli@beta verify --suite auto
```

## Comparison (2026-12-17)

Plate (MIT; Pro `$1,490/yr`, Business `$4,990/yr`, zero hosting) vs Tiptap (`$588-$11,988/yr` + `$39/dev/mo`, custom AI/TC), Lexical/Slate/Quill (free OSS, DIY), TinyMCE/CKEditor 5 (GPL; `$79-$289/mo`), BlockNote (`$2,340/yr`, 1 app), SuperDoc (`$6,000/yr`, OOXML), Liveblocks (`$0`/`$300`/`$6,000/yr` + min; Plate ships MIT `platejs/sync`).
