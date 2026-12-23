import { expect, test } from "vitest";
import {
  allocateDeposit,
  assignProposalSpending,
  calculateUnrestrictedReserves,
  displayUnits,
  listExpiringFunds,
  parseFunds,
  previewTransfer,
  sponsorCsv,
  statement,
  timeline,
  type Fund,
} from "./restrictedFunds";

const jan = "2026-01-01";
const feb = "2026-02-01";
const source = "https://example.org/records/1";
const fund: Fund = {
  id: "A",
  treasury: "demo",
  token: "USDC",
  purpose: "Grants",
  start: jan,
  conditions: ["Receipt", "Report"],
  activity: [
    {
      id: "c",
      date: feb,
      kind: "payment",
      amount: "1.1",
      source,
      evidence: { Receipt: "R1", Report: " " },
    },
    { id: "b", date: feb, kind: "allocation", amount: "0.1", source },
    { id: "a", date: jan, kind: "allocation", amount: "10.0000001", source },
  ],
};
const target: Fund = { ...fund, id: "B", activity: [] };

test("splits a synthetic deposit across same-token funds without exceeding it", () => {
  const funds = [
    { ...fund, id: "R", activity: [] },
    { ...fund, id: "S", activity: [] },
  ];
  const deposit = {
    id: "bank-deposit-1",
    treasury: "demo",
    token: "USDC",
    date: feb,
    amount: "10",
    source,
  };
  const result = allocateDeposit(
    funds,
    deposit,
    [
      { fundId: "R", amount: "6.25" },
      { fundId: "S", amount: "3.75" },
    ],
  );
  expect(result.map((item) => item.activity.map((row) => row.amount))).toEqual([
    ["6.25"],
    ["3.75"],
  ]);
  expect(result[0].activity[0]).toMatchObject({
    depositId: deposit.id,
    source,
  });
  expect(() =>
    allocateDeposit(funds, deposit, [
      { fundId: "R", amount: "6" },
      { fundId: "S", amount: "4.0000001" },
    ]),
  ).toThrow(/exceed the deposit/);
  const firstSplit = allocateDeposit(funds, deposit, [
    { fundId: "R", amount: "6" },
  ]);
  expect(() =>
    allocateDeposit(firstSplit, deposit, [{ fundId: "S", amount: "5" }]),
  ).toThrow(/exceed the deposit/);
});

test("rejects deposit splits across tokens or treasuries", () => {
  const deposit = {
    id: "bank-deposit-2",
    treasury: "demo",
    token: "USDC",
    date: feb,
    amount: "10",
    source,
  };
  expect(() =>
    allocateDeposit([fund, { ...target, token: "XLM" }], deposit, [
      { fundId: "B", amount: "1" },
    ]),
  ).toThrow(/treasury and token/);
  expect(() =>
    allocateDeposit([fund, { ...target, treasury: "other" }], deposit, [
      { fundId: "B", amount: "1" },
    ]),
  ).toThrow(/treasury and token/);
});

test("assigns executed proposal payments and flags dates outside a fund period", () => {
  const payment = {
    proposalId: "proposal-42",
    status: "executed" as const,
    treasury: fund.treasury,
    token: fund.token,
    date: feb,
    amount: "2.5",
    source,
    evidence: { Receipt: "receipt-42" },
  };
  const assigned = assignProposalSpending(
    { ...fund, end: jan, activity: [] },
    payment,
  );
  expect(timeline(assigned)[0]).toMatchObject({
    id: payment.proposalId,
    kind: "payment",
    outsidePeriod: true,
  });
  expect(() =>
    assignProposalSpending({ ...fund, token: "XLM" }, payment),
  ).toThrow(/treasury and token/);
  expect(() =>
    assignProposalSpending({ ...fund, treasury: "other" }, payment),
  ).toThrow(/treasury and token/);
});

test("subtracts net restricted allocations and reports negative or missing reserves", () => {
  const restrictedFund: Fund = {
    ...fund,
    activity: [
      { id: "reserve-alloc", kind: "allocation", date: jan, amount: "200", source },
      {
        id: "reserve-payment",
        kind: "payment",
        date: feb,
        amount: "50",
        source,
        evidence: {},
      },
    ],
  };
  expect(
    calculateUnrestrictedReserves(
      [restrictedFund],
      [{ treasury: fund.treasury, token: fund.token, amount: "1000" }],
      feb,
    )[0],
  ).toMatchObject({
    observed: 10000000000n,
    restricted: 1500000000n,
    unrestricted: 8500000000n,
    status: "available",
  });
  expect(
    calculateUnrestrictedReserves(
      [restrictedFund],
      [{ treasury: fund.treasury, token: fund.token, amount: "100" }],
      feb,
    )[0],
  ).toMatchObject({ unrestricted: -500000000n, status: "negative" });
  expect(
    calculateUnrestrictedReserves([restrictedFund], [], feb)[0],
  ).toMatchObject({
    observed: null,
    unrestricted: null,
    status: "missing-balance",
  });
});

test("sorts expirations by remaining days, including the last eligible day", () => {
  const result = listExpiringFunds(
    [
      { ...fund, id: "later", end: "2026-01-03" },
      { ...fund, id: "last-day", end: jan },
      { ...fund, id: "past", end: "2025-12-31" },
      { ...fund, id: "open", end: undefined },
    ],
    jan,
  );
  expect(
    result.expiring.map(({ fund: item, remainingDays }) => [
      item.id,
      remainingDays,
    ]),
  ).toEqual([
    ["past", -1],
    ["last-day", 0],
    ["later", 2],
  ]);
  expect(result.openEnded.map((item) => item.id)).toEqual(["open"]);
});

test("paired preview preserves exact balances and original records", () => {
  const [a, b] = previewTransfer(fund, target, "9.0000001", feb, " Travel ");
  expect(a.activity.at(-1)).toMatchObject({
    kind: "transfer out",
    counterpart: "B",
    reason: "Travel",
  });
  expect(b.activity.at(-1)).toMatchObject({
    kind: "transfer in",
    counterpart: "A",
    id: a.activity.at(-1)?.id,
  });
  expect(statement(a, jan, feb).closing).toBe(0n);
  expect(statement(b, jan, feb).closing).toBe(
    statement(fund, jan, feb).closing,
  );
  expect(fund.activity).toHaveLength(3);
  expect(target.activity).toHaveLength(0);
});

test.each([
  { token: "XLM" },
  { treasury: "other" },
  { id: "A" },
  { start: "2027-01-01" },
])("rejects incompatible target %o", (change) => {
  expect(() =>
    previewTransfer(fund, { ...target, ...change }, "1", feb, "Travel"),
  ).toThrow();
});

test.each(["0", "-1", "0.00000001", "9.0000002"])(
  "rejects %s even before recorded spending",
  (amount) => {
    expect(() =>
      previewTransfer(fund, target, amount, jan, "Travel"),
    ).toThrow();
  },
);

test("requires a reason", () => {
  expect(() => previewTransfer(fund, target, "1", jan, " ")).toThrow(/reason/);
});

test("orders ties by ID, retains links and checks only payment evidence", () => {
  const rows = timeline({ ...fund, end: jan });
  expect(rows.map((row) => row.id)).toEqual(["a", "b", "c"]);
  expect(rows[1].missing).toEqual([]);
  expect(rows[2]).toMatchObject({
    missing: ["Report"],
    source,
    outsidePeriod: true,
  });
  expect(timeline({ ...fund, conditions: ["Receipt"] })[2].missing).toEqual([]);
});

test("adjacent inclusive periods reconcile without rounding or double counting", () => {
  const first = statement(fund, jan, "2026-01-31");
  expect(first.closing).toBe(statement(fund, feb, feb).opening);
  expect(sponsorCsv(fund, feb, feb)).toContain(
    "10.0000001,0.1,1.1,0,0,9.0000001",
  );
  expect(displayUnits(100000000000000001n)).toBe("10000000000.0000001");
  expect(() => statement(fund, feb, jan)).toThrow();
});

test("imports scoped activity and rejects conflicting tokens or unsafe links", () => {
  const json = JSON.stringify([fund]);
  expect(parseFunds(json)).toEqual([fund]);
  expect(() =>
    parseFunds(json.replace('"id":"c"', '"id":"c","token":"XLM"')),
  ).toThrow();
  expect(() =>
    parseFunds(json.replace(source, "javascript:void(0)")),
  ).toThrow();
});

import { replayActivity } from "./restrictedFunds";

const replayFund: Fund = { ...fund, id: "R", activity: [] };
const records = [
  { id: "alloc-1", date: jan, kind: "allocation" as const, amount: "10", source },
  { id: "pay-1", date: feb, kind: "payment" as const, amount: "3.5", source, evidence: { Receipt: "R1" } },
  { id: "xfer-1", date: feb, kind: "transfer out" as const, amount: "1", counterpart: "B", reason: "Travel" },
];

test("replay rebuilds the balance and a repeated import changes nothing", () => {
  const first = replayActivity(replayFund, records);
  expect(first.applied).toEqual(["alloc-1", "pay-1", "xfer-1"]);
  expect(first.balance).toBe(55000000n);
  const second = replayActivity(first.fund, records);
  expect(second.applied).toEqual([]);
  expect(second.ignored).toEqual(["alloc-1", "pay-1", "xfer-1"]);
  expect(second.balance).toBe(first.balance);
  expect(second.fund.activity).toHaveLength(3);
});

test("replay reports conflicting IDs, scope mismatches and in-batch clashes", () => {
  const base = replayActivity(replayFund, records).fund;
  const result = replayActivity(base, [
    { ...records[0], amount: "99" },
    { ...records[1], token: "XLM" } as never,
    { id: "new", date: feb, kind: "allocation", amount: "1", source },
    { id: "new", date: feb, kind: "allocation", amount: "2", source },
  ]);
  expect(result.conflicts.map((c) => c.id)).toEqual(["alloc-1", "pay-1", "new"]);
  expect(result.applied).toEqual(["new"]);
  expect(result.balance).toBe(65000000n);
  expect(base.activity).toHaveLength(3);
});
