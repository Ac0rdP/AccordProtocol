export interface DailyBalancePoint {
  date: string;
  token: string;
  balance: number;
}

export function findFirstBelowReserve(
  series: readonly DailyBalancePoint[],
  floorsByToken: Readonly<Record<string, number>>
): Record<string, string | null> {
  const result: Record<string, string | null> = {};
  for (const token of Object.keys(floorsByToken)) {
    result[token] = null;
  }

  for (const point of series) {
    const floor = floorsByToken[point.token];
    if (floor === undefined) continue;
    if (result[point.token] === null && point.balance < floor) {
      result[point.token] = point.date;
    }
  }
  return result;
}
