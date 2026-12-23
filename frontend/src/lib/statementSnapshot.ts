import {
  convertLine,
  type ConvertedLine,
  type StatementLine,
  type StatementRate,
} from "./statementConversion";

export type StatementSnapshot = {
  version: 1;
  currency: string;
  currencyDecimals: number;
  lines: {
    id: string;
    token: string;
    amount: string;
    decimals: number;
    executedAt: number;
    /** The exact quote used for this line, null if none was available. */
    quote: StatementRate | null;
  }[];
};

/** Pins the precise quote used for every line so the statement can be replayed offline. */
export function freezeSnapshot(
  lines: StatementLine[],
  converted: ConvertedLine[],
): StatementSnapshot {
  const first = converted[0];
  return {
    version: 1,
    currency: first?.currency ?? "",
    currencyDecimals: first?.currencyDecimals ?? 2,
    lines: lines.map((line, i) => {
      const quote = converted[i]?.quote ?? null;
      return {
        id: line.id,
        token: line.token,
        amount: line.amount.toString(),
        decimals: line.decimals,
        executedAt: line.executedAt,
        quote: quote ? { ...quote } : null,
      };
    }),
  };
}

export function serializeSnapshot(snapshot: StatementSnapshot): string {
  return JSON.stringify(snapshot, null, 2);
}

export function parseSnapshot(text: string): StatementSnapshot {
  const data = JSON.parse(text) as StatementSnapshot;
  if (data.version !== 1 || !Array.isArray(data.lines)) throw new Error("Unsupported snapshot");
  return data;
}

/** Replays a snapshot using only its pinned quotes, so later feed updates change nothing. */
export function replaySnapshot(snapshot: StatementSnapshot): ConvertedLine[] {
  return snapshot.lines.map((l) =>
    convertLine(
      {
        id: l.id,
        token: l.token,
        amount: BigInt(l.amount),
        decimals: l.decimals,
        executedAt: l.executedAt,
      },
      l.quote,
      snapshot.currency,
      snapshot.currencyDecimals,
    ),
  );
}
