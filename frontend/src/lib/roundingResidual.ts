import { divRound, EXACT_SCALE, type ConvertedLine } from "./statementConversion";

export type RoundingExplanation = {
  currency: string;
  currencyDecimals: number;
  lineCount: number;
  /** Lines with no price, left out of both totals. */
  unavailableCount: number;
  /** Sum of each line rounded on its own, in minor units. */
  sumOfRounded: bigint;
  /** The unrounded total rounded once, in minor units. */
  roundedAggregate: bigint;
  /** sumOfRounded minus roundedAggregate. Reported only, never applied to a line. */
  residual: bigint;
};

/** Compares the sum of rounded converted lines with the rounded aggregate. */
export function explainRounding(lines: ConvertedLine[]): RoundingExplanation {
  const first = lines[0];
  const currency = first?.currency ?? "";
  const currencyDecimals = first?.currencyDecimals ?? 2;
  let sumOfRounded = 0n;
  let exactTotal = 0n;
  let unavailableCount = 0;
  for (const line of lines) {
    if (line.currency !== currency || line.currencyDecimals !== currencyDecimals) {
      throw new Error("Lines must share one reporting currency");
    }
    if (line.minorUnits === null || line.exact === null) {
      unavailableCount += 1;
      continue;
    }
    sumOfRounded += line.minorUnits;
    exactTotal += line.exact;
  }
  const roundedAggregate = divRound(exactTotal, 10n ** BigInt(EXACT_SCALE));
  return {
    currency,
    currencyDecimals,
    lineCount: lines.length,
    unavailableCount,
    sumOfRounded,
    roundedAggregate,
    residual: sumOfRounded - roundedAggregate,
  };
}
