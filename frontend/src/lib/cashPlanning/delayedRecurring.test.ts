import { describe, it, expect } from 'vitest';
import { previewDelayedRecurring, type RecurringInstallment } from './delayedRecurring';

describe('previewDelayedRecurring (#1182)', () => {
  it('shifts future installments without mutating executed dates or inputs', () => {
    const input: RecurringInstallment[] = [
      { id: '1', dueDate: '2024-01-31', amount: 100, executed: true },
      { id: '2', dueDate: '2024-01-31', amount: 100, executed: false },
      { id: '3', dueDate: '2023-01-31', amount: 100, executed: false },
    ];

    const preview = previewDelayedRecurring(input, 1);

    expect(preview[0].dueDate).toBe('2024-01-31'); // executed preserved
    expect(preview[1].dueDate).toBe('2024-02-29'); // leap year Feb
    expect(preview[2].dueDate).toBe('2023-02-28'); // non-leap year Feb
    expect(input[1].dueDate).toBe('2024-01-31');   // original untouched
  });
});
