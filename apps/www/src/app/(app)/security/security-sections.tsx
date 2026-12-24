import { BUSINESS_CANARY_COUNT } from '@/app/(app)/account/account-catalog-business';
import {
  type TrustDocumentSection,
  TrustSubprocessorsTable,
} from '@/components/trust-document-layout';

import { BoundaryMatrix } from './security-boundary-section';
import { ComplianceScope, DeliverySpecs } from './security-compliance-section';
import { PacksAndChecks } from './security-packs-section';
import { VendorRecord } from './security-vendor-section';

export { HAIRLINE_GRID } from './security-primitives';

export const SECURITY_SECTIONS: readonly TrustDocumentSection[] = [
  {
    body: <BoundaryMatrix />,
    id: 'zero-hosting-boundary',
    title: 'What stays in your infra vs. api.platejs.org',
  },
  {
    body: <PacksAndChecks />,
    id: 'security-packs',
    title: `Business security packs & ${BUSINESS_CANARY_COUNT}-check CI proof`,
  },
  {
    body: <ComplianceScope />,
    id: 'soc2-scope',
    title: 'Compliance boundary & SOC 2 scope',
  },
  {
    body: <DeliverySpecs />,
    id: 'api-and-delivery',
    title: 'plate verify CI license model & API delivery',
  },
  {
    body: (
      <>
        <p>
          These vendors handle buyer accounts, billing, pack delivery, and
          public demos. We never send them your self-hosted production
          documents.
        </p>
        <TrustSubprocessorsTable />
      </>
    ),
    id: 'subprocessors',
    title: 'Subprocessors',
  },
  {
    body: <VendorRecord />,
    id: 'procurement',
    title: 'Vendor record, prepaid PO invoicing & disclosure',
  },
];
