import { simulatePricingScenario, simulateDiscountScenario, PricingBaseline } from '../utils/pricingSimulator';

const baseline: PricingBaseline = {
    sellingPrice: 10000,
    costPerUnit: 7500, // 7000 purchase cost + 500 other variable selling cost
    monthlyUnitsSold: 30,
};

describe('simulatePricingScenario', () => {
    it('matches the worked example: a 10% discount cuts contribution per unit by 40%', () => {
        const result = simulateDiscountScenario(baseline, 10);

        expect(result.originalContributionPerUnit).toBe(2500);
        expect(result.newPrice).toBe(9000);
        expect(result.newContributionPerUnit).toBe(1500);
        expect(result.contributionChangePct).toBeCloseTo(-40, 5);
        // "approximately 67% more units" to hold total contribution flat
        expect(result.breakEvenVolumeChangePct).toBeCloseTo(66.666, 1);
    });

    it('reports a price increase as adding contribution per unit', () => {
        const result = simulatePricingScenario({ ...baseline, priceChangePct: 5 });
        expect(result.newPrice).toBe(10500);
        expect(result.newContributionPerUnit).toBe(3000);
        expect(result.contributionChangePct).toBeCloseTo(20, 5);
        // Fewer units now needed to match today's total contribution.
        expect(result.breakEvenVolumeChangePct).toBeLessThan(0);
    });

    it('flags a price at or below cost as unsustainable, not just a bad margin', () => {
        const result = simulatePricingScenario({ ...baseline, priceChangePct: -30 }); // 10000 * 0.7 = 7000 = cost
        expect(result.newContributionPerUnit).toBe(-500);
        expect(result.verdict).toBe('unsustainable');
        expect(result.breakEvenUnitsToMatchContribution).toBe(Infinity);
        expect(result.breakEvenVolumeChangePct).toBe(Infinity);
    });

    it('passes a supplier cost increase through and shows the resulting margin compression', () => {
        const result = simulatePricingScenario({ ...baseline, costChangePct: 12 });
        expect(result.newCostPerUnit).toBeCloseTo(8400, 5);
        expect(result.newContributionPerUnit).toBeCloseTo(1600, 5);
        expect(result.newMarginPct).toBeLessThan(result.originalMarginPct);
    });

    it('separates the break-even ask from an owner-assumed volume reaction', () => {
        // Owner assumes the 10% discount will only bring 20% more volume --
        // well short of the ~67% break-even requirement.
        const result = simulateDiscountScenario(baseline, 10, 20);
        expect(result.projectedMonthlyUnits).toBe(36);
        expect(result.projectedMonthlyContribution).toBe(1500 * 36);
        expect(result.projectedContributionDeltaVsOriginal).toBeLessThan(0);
        expect(result.verdict).toBe('worsens');
    });

    it('verdict is "improves" when the assumed volume reaction clears the break-even bar', () => {
        const result = simulateDiscountScenario(baseline, 10, 80); // well above the ~67% break-even
        expect(result.projectedContributionDeltaVsOriginal).toBeGreaterThan(0);
        expect(result.verdict).toBe('improves');
    });

    it('returns null break-even figures when there is no recent sales pace to compare against', () => {
        const result = simulateDiscountScenario({ ...baseline, monthlyUnitsSold: 0 }, 10);
        expect(result.breakEvenUnitsToMatchContribution).toBeNull();
        expect(result.breakEvenVolumeChangePct).toBeNull();
        expect(result.originalMonthlyContribution).toBe(0);
    });

    it('treats a sub-1% contribution move as neutral rather than improves/worsens noise', () => {
        const result = simulatePricingScenario({ sellingPrice: 10000, costPerUnit: 7500, monthlyUnitsSold: 1000, priceChangePct: 0.01 });
        expect(result.verdict).toBe('neutral');
    });

    it('summary names the discount direction and the break-even volume ask', () => {
        const result = simulateDiscountScenario(baseline, 10);
        expect(result.summary).toMatch(/discount/i);
        expect(result.summary).toMatch(/67%/);
    });
});
