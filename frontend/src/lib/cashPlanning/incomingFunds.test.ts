import { describe, it, expect } from 'vitest';
import { summarizeInflowsByDateAndToken } from './incomingFunds';

describe('summarizeInflowsByDateAndToken (#1180)', () => {
  it('distinguishes expected from confirmed inflows across two assets on the same date', () => {
    const result = summarizeInflowsByDateAndToken([
      { date: '2026-03-01', token: 'USDC', amount: 1000, status: 'confirmed' },
      { date: '2026-03-01', token: 'USDC', amount: 500, status: 'expected' },
      { date: '2026-03-01', token: 'XLM', amount: 2500, status: 'expected' },
    ]);

    expect(result['2026-03-01'].USDC).toEqual({ expected: 500, confirmed: 1000, total: 1500 });
    expect(result['2026-03-01'].XLM).toEqual({ expected: 2500, confirmed: 0, total: 2500 });
  });
});
