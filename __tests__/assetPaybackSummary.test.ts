import { computeAssetPaybackSummary } from '../src/utils/finance';
import { Asset } from '../src/types';

const makeAsset = (overrides: Partial<Asset> = {}): Asset => ({
    id: `asset-${Math.random()}`,
    name: 'Delivery Van',
    category: 'vehicle',
    description: '',
    purchaseDate: '2020-01-01',
    purchaseCost: 1000000,
    usefulLifeYears: 5,
    residualValue: 0,
    status: 'active',
    createdAt: '2020-01-01',
    ...overrides,
});

describe('computeAssetPaybackSummary', () => {
    it('is unavailable with no active assets', () => {
        const r = computeAssetPaybackSummary([], 50000);
        expect(r.available).toBe(false);
        expect(r.items).toEqual([]);
    });

    it('ignores disposed assets', () => {
        const r = computeAssetPaybackSummary([makeAsset({ status: 'disposed' })], 50000);
        expect(r.available).toBe(false);
    });

    it('reports null payback when average monthly profit is zero or negative', () => {
        const r = computeAssetPaybackSummary([makeAsset()], 0);
        expect(r.items[0].paybackMonths).toBeNull();
        expect(r.items[0].monthsRemaining).toBeNull();
        expect(r.items[0].recovered).toBe(false);

        const rNeg = computeAssetPaybackSummary([makeAsset()], -20000);
        expect(rNeg.items[0].paybackMonths).toBeNull();
    });

    it('computes payback months as purchase cost over average monthly profit', () => {
        const r = computeAssetPaybackSummary([makeAsset({ purchaseCost: 1000000 })], 100000);
        expect(r.items[0].paybackMonths).toBe(10);
    });

    it('marks an asset recovered once enough months have elapsed since purchase', () => {
        const purchaseDate = new Date();
        purchaseDate.setFullYear(purchaseDate.getFullYear() - 2); // 24 months elapsed
        const asset = makeAsset({ purchaseCost: 1000000, purchaseDate: purchaseDate.toISOString().slice(0, 10) });
        const r = computeAssetPaybackSummary([asset], 100000); // 10-month payback, well within 24 elapsed
        expect(r.items[0].recovered).toBe(true);
        expect(r.items[0].monthsRemaining).toBeNull();
    });

    it('reports months remaining for an asset not yet recovered', () => {
        const purchaseDate = new Date();
        purchaseDate.setMonth(purchaseDate.getMonth() - 3); // 3 months elapsed
        const asset = makeAsset({ purchaseCost: 1000000, purchaseDate: purchaseDate.toISOString().slice(0, 10) });
        const r = computeAssetPaybackSummary([asset], 100000); // 10-month payback, only 3 elapsed
        expect(r.items[0].recovered).toBe(false);
        expect(r.items[0].monthsRemaining).toBeGreaterThan(0);
        expect(r.items[0].monthsRemaining).toBeLessThanOrEqual(7);
    });

    // Regression test: "3 calendar months ago, same day" is NOT always
    // 3 x 30.44 days -- the real day count varies with which months are
    // crossed (28-31 days each), so a fixed average-day-length divisor can
    // read as slightly under 3.0 depending purely on the calendar, not on
    // how much time actually passed. This exact mismatch made the test
    // above flip from passing to failing the moment "today" rolled into
    // December (Sep-Oct-Nov spans only 91 days, 91/30.44 ≈ 2.99). Fixed
    // dates here (not "now", via the injectable `now` param) so this stays
    // deterministic regardless of which day it's actually run on.
    it('computes exactly 3 months elapsed for 3 calendar months, same day-of-month, regardless of which months are crossed', () => {
        // Nov 9 -> Feb 9: spans Nov (30) + Dec (31) + Jan (31) = 92 real
        // days -- the OLD 30.44-day divisor gives 92/30.44 ≈ 3.022 (reads
        // as slightly OVER 3, the opposite skew from the Sep-Oct-Nov case
        // above, proving this isn't a one-direction rounding fluke).
        const asset = makeAsset({ purchaseCost: 1000000, purchaseDate: '2025-11-09' });
        const r = computeAssetPaybackSummary([asset], 100000, new Date('2026-02-09'));
        expect(r.items[0].monthsElapsed).toBe(3);
        expect(r.items[0].monthsRemaining).toBe(7); // 10-month payback - 3 elapsed

        // Sep 9 -> Dec 9 (the exact span that broke before this fix): 91
        // real days, 91/30.44 ≈ 2.989 -- reads as slightly UNDER 3.
        const asset2 = makeAsset({ purchaseCost: 1000000, purchaseDate: '2025-09-09' });
        const r2 = computeAssetPaybackSummary([asset2], 100000, new Date('2025-12-09'));
        expect(r2.items[0].monthsElapsed).toBe(3);
        expect(r2.items[0].monthsRemaining).toBe(7);
    });
});
