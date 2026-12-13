import { computeTariffImpact } from '../utils/tariffImpact';
import { Transaction } from '../types';

const NOW = new Date('2026-09-15T12:00:00.000Z');

function tx(overrides: Partial<Transaction>): Transaction {
    return {
        id: `t-${Math.random()}`, date: '2026-09-01', description: 'Sample',
        type: 'expense', category: 'Other', amount: 10000, status: 'paid',
        ...overrides,
    } as Transaction;
}

describe('computeTariffImpact', () => {
    it('computes landed cost at the base duty rate and default scenario spread', () => {
        const result = computeTariffImpact(1_000_000, 10);
        expect(result.baseLandedCost).toBe(1_100_000);
        expect(result.scenarios).toHaveLength(4);

        const base = result.scenarios.find(s => s.dutyRatePct === 10)!;
        expect(base.landedCost).toBe(1_100_000);
        expect(base.deltaVsBase).toBe(0);

        const worse = result.scenarios.find(s => s.dutyRatePct === 25)!; // base 10 + delta 15
        expect(worse.landedCost).toBe(1_250_000);
        expect(worse.deltaVsBase).toBe(150_000);
    });

    it('respects a custom scenario delta spread', () => {
        const result = computeTariffImpact(100_000, 5, { scenarioDeltasPp: [0, 20] });
        expect(result.scenarios.map(s => s.dutyRatePct)).toEqual([5, 25]);
    });

    it('never produces a duty rate below 0, even with a large negative delta', () => {
        const result = computeTariffImpact(100_000, 5, { scenarioDeltasPp: [-20] });
        expect(result.scenarios[0].dutyRatePct).toBe(0);
    });

    it('leaves margin fields null when no sale price is given', () => {
        const result = computeTariffImpact(1_000_000, 10);
        expect(result.scenarios.every(s => s.marginAfter === null && s.marginPctAfter === null)).toBe(true);
    });

    it('computes margin impact per scenario when a sale price is given', () => {
        const result = computeTariffImpact(1_000_000, 10, {
            salePrice: 1_300_000,
            scenarioDeltasPp: [0, 15],
        });
        const base = result.scenarios.find(s => s.dutyRatePct === 10)!;
        const worse = result.scenarios.find(s => s.dutyRatePct === 25)!;
        expect(base.marginAfter).toBe(200_000); // 1,300,000 - 1,100,000
        expect(base.marginPctAfter).toBeCloseTo((200_000 / 1_300_000) * 100, 5);
        // Higher duty -> higher landed cost -> thinner margin.
        expect(worse.marginAfter!).toBeLessThan(base.marginAfter!);
    });

    it('leaves runwayDaysAfter null when no cash context is given', () => {
        const result = computeTariffImpact(1_000_000, 10);
        expect(result.scenarios.every(s => s.runwayDaysAfter === null)).toBe(true);
    });

    it('computes runway impact per scenario when cash context is given', () => {
        const txs = [tx({ amount: 30000, date: '2026-08-20', isRecurring: false })]; // dailyBurn = 1000/day
        const result = computeTariffImpact(1_000_000, 10, {
            scenarioDeltasPp: [0, 15],
            transactions: txs,
            cashBalance: 20_000_000,
            now: NOW,
        });
        const base = result.scenarios.find(s => s.dutyRatePct === 10)!;
        const worse = result.scenarios.find(s => s.dutyRatePct === 25)!;
        // Higher duty -> more cash spent landing the shipment -> less runway left.
        expect(worse.runwayDaysAfter).toBeLessThan(base.runwayDaysAfter!);
    });

    it('clamps runwayDaysAfter to 0 when the shipment would overdraw the balance, never negative', () => {
        const txs = [tx({ amount: 30000, date: '2026-08-20', isRecurring: false })]; // dailyBurn = 1000/day
        const result = computeTariffImpact(1_000_000, 10, {
            scenarioDeltasPp: [50], // 1,000,000 * 1.6 = 1,600,000 against a much smaller balance
            transactions: txs,
            cashBalance: 500_000,
            now: NOW,
        });
        expect(result.scenarios[0].runwayDaysAfter).toBe(0);
    });
});
