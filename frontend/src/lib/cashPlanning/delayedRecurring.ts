export interface RecurringInstallment {
  id: string;
  dueDate: string; // YYYY-MM-DD
  amount: number;
  executed: boolean;
}

function addMonthsClamped(isoDate: string, months: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const targetMonthIndex = m - 1 + months;
  const targetYear = y + Math.floor(targetMonthIndex / 12);
  const normalizedMonth = ((targetMonthIndex % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(targetYear, normalizedMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(d, lastDay);
  const mm = String(normalizedMonth + 1).padStart(2, '0');
  const dd = String(clampedDay).padStart(2, '0');
  return `${targetYear}-${mm}-${dd}`;
}

export function previewDelayedRecurring(
  installments: readonly RecurringInstallment[],
  delayMonths: number
): RecurringInstallment[] {
  return installments.map((item) =>
    item.executed
      ? { ...item }
      : { ...item, dueDate: addMonthsClamped(item.dueDate, delayMonths) }
  );
}
