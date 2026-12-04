import {
    canViewFinancials, isScreenAllowedForRole,
    canManageTeam, canManagePaymentSettings, canDeleteBusinessData, canPublishToLenders,
    canWriteBusinessData,
} from '../src/utils/rolePermissions';

describe('canViewFinancials', () => {
    it('is true for owner and accountant', () => {
        expect(canViewFinancials('owner')).toBe(true);
        expect(canViewFinancials('accountant')).toBe(true);
    });

    it('is false for staff', () => {
        expect(canViewFinancials('staff')).toBe(false);
    });
});

describe('isScreenAllowedForRole', () => {
    it('allows owner and accountant everywhere', () => {
        expect(isScreenAllowedForRole('reports', 'owner')).toBe(true);
        expect(isScreenAllowedForRole('reports', 'accountant')).toBe(true);
    });

    it('allows staff to reach operational screens', () => {
        expect(isScreenAllowedForRole('dashboard', 'staff')).toBe(true);
        expect(isScreenAllowedForRole('transactions', 'staff')).toBe(true);
        expect(isScreenAllowedForRole('invoices', 'staff')).toBe(true);
        expect(isScreenAllowedForRole('inventory', 'staff')).toBe(true);
    });

    it('blocks staff from financial screens', () => {
        expect(isScreenAllowedForRole('reports', 'staff')).toBe(false);
        expect(isScreenAllowedForRole('business-passport', 'staff')).toBe(false);
        expect(isScreenAllowedForRole('cfo', 'staff')).toBe(false);
        expect(isScreenAllowedForRole('settings', 'staff')).toBe(false);
        expect(isScreenAllowedForRole('loans', 'staff')).toBe(false);
        expect(isScreenAllowedForRole('assets', 'staff')).toBe(false);
        expect(isScreenAllowedForRole('payroll', 'staff')).toBe(false);
    });

    it('allows external_accountant to reach financial reporting screens', () => {
        expect(isScreenAllowedForRole('reports', 'external_accountant')).toBe(true);
        expect(isScreenAllowedForRole('reconciliation', 'external_accountant')).toBe(true);
        expect(isScreenAllowedForRole('business-passport', 'external_accountant')).toBe(true);
        expect(isScreenAllowedForRole('dashboard', 'external_accountant')).toBe(true);
    });

    it('blocks external_accountant from operational and owner/admin-only screens', () => {
        expect(isScreenAllowedForRole('invoices', 'external_accountant')).toBe(false);
        expect(isScreenAllowedForRole('inventory', 'external_accountant')).toBe(false);
        expect(isScreenAllowedForRole('payroll', 'external_accountant')).toBe(false);
        expect(isScreenAllowedForRole('settings', 'external_accountant')).toBe(false);
    });

    it('allows admin everywhere, same as owner', () => {
        expect(isScreenAllowedForRole('settings', 'admin')).toBe(true);
        expect(isScreenAllowedForRole('reports', 'admin')).toBe(true);
    });
});

describe('admin vs owner capability split', () => {
    it('grants admin team/payment/lender-publishing management, same as owner', () => {
        expect(canManageTeam('admin')).toBe(true);
        expect(canManagePaymentSettings('admin')).toBe(true);
        expect(canPublishToLenders('admin')).toBe(true);
    });

    it('reserves business-data deletion for owner only, even from admin', () => {
        expect(canDeleteBusinessData('owner')).toBe(true);
        expect(canDeleteBusinessData('admin')).toBe(false);
        expect(canDeleteBusinessData('accountant')).toBe(false);
    });

    it('denies manager/accountant/external_accountant/staff the owner/admin-only actions', () => {
        for (const role of ['manager', 'accountant', 'external_accountant', 'staff'] as const) {
            expect(canManageTeam(role)).toBe(false);
            expect(canManagePaymentSettings(role)).toBe(false);
            expect(canPublishToLenders(role)).toBe(false);
            expect(canDeleteBusinessData(role)).toBe(false);
        }
    });
});

describe('canViewFinancials for the new roles', () => {
    it('is true for admin and external_accountant', () => {
        expect(canViewFinancials('admin')).toBe(true);
        expect(canViewFinancials('external_accountant')).toBe(true);
    });

    it('is true for viewer -- read-only still means full financial visibility', () => {
        expect(canViewFinancials('viewer')).toBe(true);
    });
});

describe('viewer role -- read-only enforcement', () => {
    it('allows viewer the same reporting screens as external_accountant', () => {
        expect(isScreenAllowedForRole('reports', 'viewer')).toBe(true);
        expect(isScreenAllowedForRole('business-passport', 'viewer')).toBe(true);
        expect(isScreenAllowedForRole('dashboard', 'viewer')).toBe(true);
    });

    it('blocks viewer from every write-capable screen, including reconciliation and import', () => {
        expect(isScreenAllowedForRole('invoices', 'viewer')).toBe(false);
        expect(isScreenAllowedForRole('inventory', 'viewer')).toBe(false);
        expect(isScreenAllowedForRole('settings', 'viewer')).toBe(false);
        expect(isScreenAllowedForRole('reconciliation', 'viewer')).toBe(false);
        expect(isScreenAllowedForRole('import-transactions', 'viewer')).toBe(false);
    });

    it('denies viewer every owner/admin-only action', () => {
        expect(canManageTeam('viewer')).toBe(false);
        expect(canManagePaymentSettings('viewer')).toBe(false);
        expect(canPublishToLenders('viewer')).toBe(false);
        expect(canDeleteBusinessData('viewer')).toBe(false);
    });
});

describe('canWriteBusinessData -- the general write gate', () => {
    // Dashboard, Transactions, Macro Assumptions, Reports, and Data
    // Integrity are all screens viewer/external_accountant can OPEN (per
    // isScreenAllowedForRole above) that also have an add/edit/delete
    // action on them -- this is the check that actually stops the write on
    // each, since screen-level allowlisting alone never did.
    it('denies viewer and external_accountant -- the two roles documented as never writing anywhere', () => {
        expect(canWriteBusinessData('viewer')).toBe(false);
        expect(canWriteBusinessData('external_accountant')).toBe(false);
    });

    it('allows every other role, including staff -- Quick Add / logging a sale is staff\'s actual job', () => {
        for (const role of ['owner', 'admin', 'accountant', 'manager', 'staff'] as const) {
            expect(canWriteBusinessData(role)).toBe(true);
        }
    });
});

describe('POS/Checkout and its new screens, across every role', () => {
    it('lets staff ring up sales, run tabs, and see the storefront/online-orders screens', () => {
        expect(isScreenAllowedForRole('checkout', 'staff')).toBe(true);
        expect(isScreenAllowedForRole('storefront', 'staff')).toBe(true);
        expect(isScreenAllowedForRole('online-orders', 'staff')).toBe(true);
        expect(isScreenAllowedForRole('business-resilience', 'staff')).toBe(true);
    });

    it('keeps storefront curation (publishing a public catalog) owner/admin-only, not staff', () => {
        expect(isScreenAllowedForRole('storefront-settings', 'staff')).toBe(false);
        expect(isScreenAllowedForRole('storefront-settings', 'owner')).toBe(true);
        expect(isScreenAllowedForRole('storefront-settings', 'admin')).toBe(true);
    });

    it('blocks external_accountant and viewer from every operational POS screen -- reporting/read-only roles never ring up a sale', () => {
        for (const role of ['external_accountant', 'viewer'] as const) {
            expect(isScreenAllowedForRole('checkout', role)).toBe(false);
            expect(isScreenAllowedForRole('online-orders', role)).toBe(false);
            expect(isScreenAllowedForRole('storefront-settings', role)).toBe(false);
        }
    });

    it('still lets external_accountant and viewer see Business Resilience -- a diagnostic/reporting screen, not an operational one', () => {
        expect(isScreenAllowedForRole('business-resilience', 'external_accountant')).toBe(true);
        expect(isScreenAllowedForRole('business-resilience', 'viewer')).toBe(true);
    });

    it('blocks staff from internal-funding/credit-worthiness -- the two screens Business Resilience links deeper into, so it must hide those specific links for staff rather than let them bounce to RestrictedAccessScreen', () => {
        expect(isScreenAllowedForRole('internal-funding', 'staff')).toBe(false);
        expect(isScreenAllowedForRole('credit-worthiness', 'staff')).toBe(false);
    });
});

describe('PUBLIC_SCREENS -- reachable regardless of role, including a restricted one', () => {
    it('allows storefront and payment-complete for every role, even viewer/external_accountant', () => {
        for (const role of ['owner', 'admin', 'accountant', 'manager', 'staff', 'external_accountant', 'viewer'] as const) {
            expect(isScreenAllowedForRole('storefront', role)).toBe(true);
            expect(isScreenAllowedForRole('payment-complete', role)).toBe(true);
        }
    });

    it('does NOT extend the same public treatment to payment-link -- that is the merchant-facing request-a-payment screen', () => {
        expect(isScreenAllowedForRole('payment-link', 'viewer')).toBe(false);
        expect(isScreenAllowedForRole('payment-link', 'external_accountant')).toBe(false);
        expect(isScreenAllowedForRole('payment-link', 'staff')).toBe(true); // staff's own allowlist still grants it
    });
});
