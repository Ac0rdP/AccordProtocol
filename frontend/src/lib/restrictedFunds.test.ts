import { expect, test } from "vitest";
import {
  displayUnits,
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
