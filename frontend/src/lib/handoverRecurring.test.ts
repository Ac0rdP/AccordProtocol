import { describe, expect, it } from "vitest";
import { getRecurringPaymentsForDepartingOwner } from "./workflows";
import type { RecurringPayment } from "../types/accord";

function makeSchedule(overrides: Partial<RecurringPayment> = {}): RecurringPayment {
  return {
    id: 1,
    proposer: "GCREATOR",
    recipient: "GRECIPIENT",
    token: "XLM",
    amount: "50",
    intervalSecs: 86400,
    startTime: 0,
    totalDisbursed: "0",
    lastDisbursedAt: 0,
    status: "active",
    kind: "fixed_amount_per_period",
    category: "Ops",
    description: "Test schedule",
    ...overrides,
  };
}

describe("getRecurringPaymentsForDepartingOwner (#1243)", () => {
  const departing = "GDEPARTING";

  it("includes a schedule created by the departing owner", () => {
    const schedules = [makeSchedule({ id: 1, proposer: departing })];
    expect(getRecurringPaymentsForDepartingOwner(schedules, departing)).toEqual([
      { schedule: schedules[0], involvement: "creator" },
    ]);
  });

  it("includes a schedule paying the departing owner", () => {
    const schedules = [makeSchedule({ id: 2, recipient: departing })];
    expect(getRecurringPaymentsForDepartingOwner(schedules, departing)).toEqual([
      { schedule: schedules[0], involvement: "recipient" },
    ]);
  });

  it("excludes schedules with no connection to the departing owner", () => {
    const schedules = [makeSchedule({ id: 3, proposer: "GOTHER", recipient: "GANOTHER" })];
    expect(getRecurringPaymentsForDepartingOwner(schedules, departing)).toEqual([]);
  });

  it("excludes cancelled/completed schedules", () => {
    const schedules = [makeSchedule({ id: 4, proposer: departing, status: "cancelled" })];
    expect(getRecurringPaymentsForDepartingOwner(schedules, departing)).toEqual([]);
  });
});
