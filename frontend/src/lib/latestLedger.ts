/** Highest ledger seen in a proposal's event feed, or null when none carry one. */
export function latestLedger(events: Array<{ ledger?: number }>): number | null {
  let max: number | null = null;
  for (const event of events) {
    if (typeof event.ledger === "number" && Number.isFinite(event.ledger)) {
      max = max === null ? event.ledger : Math.max(max, event.ledger);
    }
  }
  return max;
}
