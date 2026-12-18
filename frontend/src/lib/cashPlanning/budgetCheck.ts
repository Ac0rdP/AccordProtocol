export interface BudgetCheckInput {
  departmentBudget: number;
  spentToDate: number;
  draftAmount: number;
  contractLimit: number;
}

export interface BudgetCheckResult {
  remainingAfterDraft: number;
  advisoryBudgetExceeded: boolean;
  contractLimitExceeded: boolean;
}

export function checkProposedPaymentAgainstBudget(
  input: BudgetCheckInput
): BudgetCheckResult {
  const remainingAfterDraft = input.departmentBudget - input.spentToDate - input.draftAmount;
  return {
    remainingAfterDraft,
    advisoryBudgetExceeded: remainingAfterDraft < 0,
    contractLimitExceeded: input.draftAmount > input.contractLimit,
  };
}
