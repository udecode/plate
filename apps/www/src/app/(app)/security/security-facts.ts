import {
  BUSINESS_CANARY_COUNT,
  BUSINESS_CANARY_GROUPS,
  BUSINESS_MODULE_COUNT,
  BUSINESS_MODULES,
  BUSINESS_VERIFY_SUITE_COUNT,
  type BusinessCanaryGroupId,
  type BusinessModuleName,
} from '@/app/(app)/account/account-catalog-business';
import { PRICING_CHECKOUT_FLAGS, PRICING_TIERS } from '@/lib/pricing';

const businessTier = PRICING_TIERS.find((tier) => tier.id === 'business');
if (!businessTier) throw new Error('PRICING_TIERS has no business tier.');

export const BUSINESS_PRICE = businessTier.priceLabel;
export const INVOICE_HREF = '/pricing?tier=business#business-invoice';
export const INVOICE_LABEL = `Prepaid Invoice & PO (${BUSINESS_PRICE})`;
export const VAT_NUMBER = 'BE0775.660.203';

const checkoutChannel = PRICING_CHECKOUT_FLAGS.businessStripeHandoff
  ? 'Self-serve annual card checkout'
  : 'Email checkout';

const invoiceChannel = PRICING_CHECKOUT_FLAGS.businessStripeHandoff
  ? 'via Stripe'
  : 'issued via email checkout';

const cardCheckoutEnabled =
  PRICING_CHECKOUT_FLAGS.proStripeHandoff ||
  PRICING_CHECKOUT_FLAGS.businessStripeHandoff;

export const BUYER_RECORDS_DETAIL = cardCheckoutEnabled
  ? 'Cloudflare Workers, D1, and R2. Stripe (PCI DSS Level 1) handles cards.'
  : 'Cloudflare Workers, D1, and R2. Email checkout and prepaid POs today; Stripe (PCI DSS Level 1) handles cards when card checkout is enabled.';

export const STRIPE_SUBPROCESSOR_SCOPE = cardCheckoutEnabled
  ? 'Card payments, PCI DSS Level 1'
  : 'Card payments when enabled, PCI DSS Level 1';

export const INVOICE_DELIVERY_COPY = `Peppol e-invoices for Belgian domestic B2B. VAT-compliant invoices ${invoiceChannel} for EU and non-EU buyers.`;

export const CHECKOUT_COPY = `${checkoutChannel} or prepaid annual invoice & Purchase Order (PO) at ${BUSINESS_PRICE} under standard click-through Terms (async default, optional 15-min diligence call; access starts when payment clears).`;

export const PAGE_DESCRIPTION = `What stays in your infra vs. api.platejs.org, ${BUSINESS_CANARY_COUNT} CI checks across ${BUSINESS_MODULE_COUNT} self-hosted security packs, SOC 2 scope, and ${BUSINESS_PRICE} ${checkoutChannel.toLowerCase()} or prepaid invoice & PO.`;

export const POSTURE = [
  {
    detail: 'Editor, sync, DB & AI keys stay in your cloud or VPC',
    fact: 'Zero hosting',
    label: 'Deployment',
  },
  {
    detail: `${BUSINESS_VERIFY_SUITE_COUNT} local suites; key-only license exchange or offline JWT`,
    fact: `${BUSINESS_CANARY_COUNT} checks · ${BUSINESS_MODULE_COUNT} packs`,
    label: 'CI Verification',
  },
  {
    detail: 'No SOC 2, ISO, or HIPAA BAA; subprocessors listed',
    fact: 'Not a SaaS processor',
    label: 'Compliance Scope',
  },
  {
    detail: 'UDECODE SRL (BE\u00A0VAT). Prepaid PO, async default',
    fact: `${BUSINESS_PRICE} Business`,
    label: 'Procurement',
  },
] as const;

const MODULE_SUMMARIES: Record<BusinessModuleName, string> = {
  'agent-security':
    'Propose-only agents, plus policy for memory, automations, deep research, and MCP Apps.',
  'compliance-pdf':
    'Redacted PDF export in a zero-network worker, with watermarks and a signed SHA-256 attestation.',
  'records-security':
    'Row and field access rules, role-scoped portals, and quarantined CSV and XLSX imports.',
  'security-kernel':
    'Wire redaction, comments, approvals, audit evidence, SIEM streaming, and CIDR allowlists.',
};

export const SECURITY_PACKS = BUSINESS_MODULES.map((module) => ({
  href: module.docHref,
  name: `@plate-business/${module.name}`,
  summary: MODULE_SUMMARIES[module.name],
  title: module.title,
}));

const CHECK_GROUP_COPY: Record<
  BusinessCanaryGroupId,
  { detail: string; label: string }
> = {
  agents: {
    detail: 'Confinement, budgets, memory, MCP Apps',
    label: 'Agent sandboxes',
  },
  approvals: {
    detail: 'Pinned revisions, receipts, sessions',
    label: 'Approvals',
  },
  publishing: {
    detail: 'PDF, share links, audit, legal hold',
    label: 'Publishing & audit',
  },
  'read-isolation': {
    detail: 'Wire, section, field, and table ACLs',
    label: 'Read isolation',
  },
};

export const CHECK_GROUPS = BUSINESS_CANARY_GROUPS.map((group) => ({
  ...CHECK_GROUP_COPY[group.id],
  count: group.canaries.length,
  id: group.id,
}));
