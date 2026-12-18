import { describe, it, expect } from 'vitest';
import { checkProposedPaymentAgainstBudget } from './budgetCheck';

describe('checkProposedPaymentAgainstBudget (#1178)', () => {
  it('distinguishes advisory budget warnings from contract-enforced limits', () => {
    const advisoryOnly = checkProposedPaymentAgainstBudget({
      departmentBudget: 1000,
      spentToDate: 700,
      draftAmount: 400,
      contractLimit: 500,
    });
    expect(advisoryOnly).toEqual({
      remainingAfterDraft: -100,
      advisoryBudgetExceeded: true,
      contractLimitExceeded: false,
    });

    const contractExceeded = checkProposedPaymentAgainstBudget({
      departmentBudget: 2000,
      spentToDate: 0,
      draftAmount: 600,
      contractLimit: 500,
    });
    expect(contractExceeded).toEqual({
      remainingAfterDraft: 1400,
      advisoryBudgetExceeded: false,
      contractLimitExceeded: true,
    });
  });
});
