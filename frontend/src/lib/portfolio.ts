const PORTFOLIO_STORAGE_KEY = "accord-portfolio-contracts";

export function loadPortfolioContractIds(): string[] {
  const raw = window.localStorage.getItem(PORTFOLIO_STORAGE_KEY);
  if (raw === null) {
    const defaultContractId = import.meta.env.VITE_CONTRACT_ADDRESS as string;
    return defaultContractId ? [defaultContractId] : [];
  }

  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error("Saved portfolio list is invalid. Remove its local storage entry to reset it.");
  }

  if (
    !Array.isArray(value) ||
    !value.every((contractId) => typeof contractId === "string")
  ) {
    throw new Error("Saved portfolio list is invalid. Remove its local storage entry to reset it.");
  }
  return Array.from(new Set(value.map((contractId: string) => contractId.trim()).filter(Boolean)));
}

export function savePortfolioContractIds(contractIds: string[]): void {
  window.localStorage.setItem(
    PORTFOLIO_STORAGE_KEY,
    JSON.stringify(contractIds),
  );
}

export { PORTFOLIO_STORAGE_KEY };

/** A restriction on part of a treasury's balance. It is a record kept here, not enforced on-chain. */
export type EarmarkedFund = {
  id: string;
  /** One treasury (contract id) and one token per fund. */
  treasury: string;
  token: string;
  purpose: string;
  startDate: string;
  endDate: string | null;
  restriction: "off-chain record";
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function validDate(value: string): boolean {
  return ISO_DATE.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
}

export function createEarmarkedFund(input: {
  treasury: string;
  token: string;
  purpose: string;
  startDate: string;
  endDate?: string | null;
}): EarmarkedFund {
  const treasury = input.treasury.trim();
  const token = input.token.trim().toUpperCase();
  const purpose = input.purpose.trim();
  if (!treasury) throw new Error("A fund belongs to one treasury.");
  if (!token) throw new Error("A fund is held in one token.");
  if (!purpose) throw new Error("Describe what the fund is earmarked for.");
  if (!validDate(input.startDate)) throw new Error("Start date must be a YYYY-MM-DD date.");
  const endDate = input.endDate ? input.endDate : null;
  if (endDate !== null && (!validDate(endDate) || endDate < input.startDate)) {
    throw new Error("End date must be a valid date on or after the start date.");
  }
  return {
    id: `${treasury}:${token}:${input.startDate}:${purpose.toLowerCase()}`,
    treasury,
    token,
    purpose,
    startDate: input.startDate,
    endDate,
    restriction: "off-chain record",
  };
}

/** Only funds that belong to the given treasury, so another treasury's records never show up. */
export function fundsForTreasury(funds: EarmarkedFund[], treasury: string): EarmarkedFund[] {
  return funds.filter((fund) => fund.treasury === treasury);
}
