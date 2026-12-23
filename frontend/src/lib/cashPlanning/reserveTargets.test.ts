import { describe, it, expect } from 'vitest';
import { findFirstBelowReserve } from './reserveTargets';

describe('findFirstBelowReserve (#1181)', () => {
  it('treats equality as sufficient and returns first date strictly below floor', () => {
    const floors = { USDC: 500, XLM: 1000 };
    const series = [
      { date: '2026-01-01', token: 'USDC', balance: 500 }, // equal -> sufficient
      { date: '2026-01-02', token: 'USDC', balance: 499 }, // below floor
      { date: '2026-01-03', token: 'USDC', balance: 200 },
      { date: '2026-01-01', token: 'XLM', balance: 1000 }, // equal -> sufficient
    ];

    expect(findFirstBelowReserve(series, floors)).toEqual({
      USDC: '2026-01-02',
      XLM: null,
    });
  });
});
