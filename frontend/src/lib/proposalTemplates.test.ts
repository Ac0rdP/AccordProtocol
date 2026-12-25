import { describe, expect, test } from "vitest";
import {
  addExactDecimals,
  applySingleSupplierCredit,
  applySupplierCredits,
  buildOpenOrderAgingReport,
  buildPaymentProposalTemplates,
  buildPostCreditPaymentTemplates,
  calculateAgeDays,
  compareExactDecimals,
  DEFAULT_AGING_AS_OF_DATE,
  exportAgingReportCsv,
  getAgingBucket,
  getAvailableSupplierCredits,
  subtractExactDecimals,
  SYNTHETIC_CREDIT_APPLICATIONS,
  SYNTHETIC_PURCHASE_ORDERS,
  SYNTHETIC_SUPPLIER_CREDITS,
  type PurchaseOrder,
  type SupplierCredit,
} from "./proposalTemplates";

describe("open order aging report", () => {
  test("tests every aging bucket boundary (0, 30, 31, 60, 61, 90, 91 days)", () => {
    expect(getAgingBucket(0)).toBe("0-30");
    expect(getAgingBucket(30)).toBe("0-30");
    expect(getAgingBucket(31)).toBe("31-60");
    expect(getAgingBucket(60)).toBe("31-60");
    expect(getAgingBucket(61)).toBe("61-90");
    expect(getAgingBucket(90)).toBe("61-90");
    expect(getAgingBucket(91)).toBe("90+");

    const boundaryOrders: PurchaseOrder[] = [
      {
        id: "B-0",
        treasury: "Primary Treasury",
        supplierId: "sup-1",
        supplierName: "Boundary Supply",
        token: "USDC",
        quantity: "1",
        tokenAmount: "10.01",
        createdAt: "2026-06-30", // 0 days
        status: "open",
      },
      {
        id: "B-30",
        treasury: "Primary Treasury",
        supplierId: "sup-1",
        supplierName: "Boundary Supply",
        token: "USDC",
        quantity: "1",
        tokenAmount: "10.02",
        createdAt: "2026-05-31", // 30 days
        status: "open",
      },
      {
        id: "B-31",
        treasury: "Primary Treasury",
        supplierId: "sup-1",
        supplierName: "Boundary Supply",
        token: "USDC",
        quantity: "1",
        tokenAmount: "10.03",
        createdAt: "2026-05-30", // 31 days
        status: "open",
      },
      {
        id: "B-60",
        treasury: "Primary Treasury",
        supplierId: "sup-1",
        supplierName: "Boundary Supply",
        token: "USDC",
        quantity: "1",
        tokenAmount: "10.04",
        createdAt: "2026-05-01", // 60 days
        status: "open",
      },
      {
        id: "B-61",
        treasury: "Primary Treasury",
        supplierId: "sup-1",
        supplierName: "Boundary Supply",
        token: "USDC",
        quantity: "1",
        tokenAmount: "10.05",
        createdAt: "2026-04-30", // 61 days
        status: "open",
      },
      {
        id: "B-90",
        treasury: "Primary Treasury",
        supplierId: "sup-1",
        supplierName: "Boundary Supply",
        token: "USDC",
        quantity: "1",
        tokenAmount: "10.06",
        createdAt: "2026-04-01", // 90 days
        status: "open",
      },
      {
        id: "B-91",
        treasury: "Primary Treasury",
        supplierId: "sup-1",
        supplierName: "Boundary Supply",
        token: "USDC",
        quantity: "1",
        tokenAmount: "10.07",
        createdAt: "2026-03-31", // 91 days
        status: "open",
      },
    ];

    const report = buildOpenOrderAgingReport(boundaryOrders, {
      asOf: "2026-06-30",
    });

    expect(report.buckets).toEqual({
      "0-30": { orderCount: 2 },
      "31-60": { orderCount: 2 },
      "61-90": { orderCount: 2 },
      "90+": { orderCount: 1 },
    });

    const supplier = report.treasuries[0].suppliers[0];
    expect(supplier.buckets["0-30"].orders.map((o) => o.id)).toEqual([
      "B-30",
      "B-0",
    ]);
    expect(supplier.buckets["31-60"].orders.map((o) => o.id)).toEqual([
      "B-60",
      "B-31",
    ]);
    expect(supplier.buckets["61-90"].orders.map((o) => o.id)).toEqual([
      "B-90",
      "B-61",
    ]);
    expect(supplier.buckets["90+"].orders.map((o) => o.id)).toEqual(["B-91"]);
  });

  test("excludes closed, fulfilled, and cancelled orders and keeps treasuries separate", () => {
    const orders: PurchaseOrder[] = [
      ...SYNTHETIC_PURCHASE_ORDERS,
      {
        id: "PO-FULFILLED",
        treasury: "Primary Treasury",
        supplierId: "sup-acme",
        supplierName: "Acme Cloud",
        token: "USDC",
        quantity: "50",
        tokenAmount: "50000",
        createdAt: "2026-04-15",
        status: "fulfilled",
      },
      {
        id: "PO-CANCELLED",
        treasury: "Primary Treasury",
        supplierId: "sup-acme",
        supplierName: "Acme Cloud",
        token: "USDC",
        quantity: "25",
        tokenAmount: "25000",
        createdAt: "2026-04-15",
        status: "cancelled",
      },
    ];

    const report = buildOpenOrderAgingReport(orders, {
      asOf: DEFAULT_AGING_AS_OF_DATE,
    });

    expect(report.totalOpenOrders).toBe(8);
    expect(report.excludedClosedOrders).toBe(3); // PO-1008 closed + PO-FULFILLED + PO-CANCELLED
    expect(report.treasuries.map((t) => t.treasury)).toEqual([
      "Primary Treasury",
      "R&D Treasury",
    ]);

    const primary = report.treasuries[0];
    const rd = report.treasuries[1];

    // Same supplier (sup-acme) in Primary Treasury vs R&D Treasury stays isolated
    const primaryAcme = primary.suppliers.find(
      (s) => s.supplierId === "sup-acme",
    );
    const rdAcme = rd.suppliers.find((s) => s.supplierId === "sup-acme");

    expect(primaryAcme?.orderCount).toBe(3);
    expect(primaryAcme?.totalQuantity).toBe("6");
    expect(primaryAcme?.totalTokenAmount).toBe("2300.0000000");

    expect(rdAcme?.orderCount).toBe(1);
    expect(rdAcme?.totalQuantity).toBe("4");
    expect(rdAcme?.totalTokenAmount).toBe("3100.75");
  });

  test("preserves exact decimal quantities and token amounts without floating-point drift", () => {
    // 0.1 + 0.2 = 0.30000000000000004 in IEEE-754 float, but exact here
    expect(addExactDecimals(["0.1", "0.2"])).toBe("0.3");
    expect(
      addExactDecimals(["1250.5000001", "249.4999999", "800.0000000"]),
    ).toBe("2300.0000000");
    expect(addExactDecimals(["0.0000001", "0.0000002", "1.5"])).toBe(
      "1.5000003",
    );

    const report = buildOpenOrderAgingReport(SYNTHETIC_PURCHASE_ORDERS, {
      asOf: DEFAULT_AGING_AS_OF_DATE,
    });
    const csv = exportAgingReportCsv(report);

    expect(csv).toContain(
      '"Primary Treasury","sup-acme","Acme Cloud","USDC","0-30 days",2,"5","1500.0000000"',
    );
    expect(csv).toContain(
      '"R&D Treasury","sup-acme","Acme Cloud","USDC","31-60 days",1,"4","3100.75"',
    );
    expect(csv).not.toContain("PO-1008");
    expect(csv).not.toContain("99999.00");

    const templates = buildPaymentProposalTemplates(report);
    const primaryAcmeTemplate = templates.find(
      (t) =>
        t.treasury === "Primary Treasury" && t.supplierId === "sup-acme",
    );
    expect(primaryAcmeTemplate).toEqual({
      treasury: "Primary Treasury",
      supplierId: "sup-acme",
      supplierName: "Acme Cloud",
      token: "USDC",
      amount: "2300.0000000",
      quantity: "6",
      description:
        "Supplier settlement for Acme Cloud (PO-1002, PO-1001, PO-1003)",
      orderIds: ["PO-1002", "PO-1001", "PO-1003"],
      source: "off-chain-template",
    });
  });

  test("edge cases: handles future-dated orders, fractional quantities, and negative/invalid values", () => {
    const orders: PurchaseOrder[] = [
      {
        id: "PO-FRAC-1",
        treasury: "Ops Treasury",
        supplierId: "sup-parts",
        supplierName: "Precision Parts",
        token: "USDC",
        quantity: "1.250",
        tokenAmount: "100.1234567",
        createdAt: "2026-06-29T12:00:00Z",
        status: "open",
      },
      {
        id: "PO-FRAC-2",
        treasury: "Ops Treasury",
        supplierId: "sup-parts",
        supplierName: "Precision Parts",
        token: "USDC",
        quantity: "2.750",
        tokenAmount: "200.8765433",
        createdAt: "2026-06-30T00:00:00Z",
        status: "partially_fulfilled",
      },
      {
        id: "PO-FUTURE",
        treasury: "Ops Treasury",
        supplierId: "sup-parts",
        supplierName: "Precision Parts",
        token: "USDC",
        quantity: "10",
        tokenAmount: "5000",
        createdAt: "2026-07-05", // after asOf 2026-06-30
        status: "open",
      },
    ];

    const report = buildOpenOrderAgingReport(orders, { asOf: "2026-06-30" });
    expect(report.totalOpenOrders).toBe(2);
    expect(report.excludedFutureOrders).toBe(1);
    expect(report.treasuries[0].totalsByToken.USDC).toEqual({
      orderCount: 2,
      totalQuantity: "4.000",
      totalTokenAmount: "301.0000000",
    });

    expect(calculateAgeDays("2026-06-30", "2026-06-30")).toBe(0);
    expect(() => getAgingBucket(-1)).toThrow(/non-negative/i);
    expect(() =>
      buildOpenOrderAgingReport([
        {
          id: "PO-NEG",
          treasury: "Ops Treasury",
          supplierId: "sup-parts",
          supplierName: "Precision Parts",
          token: "USDC",
          quantity: "-1",
          tokenAmount: "10",
          createdAt: "2026-06-01",
          status: "open",
        },
      ]),
    ).toThrow(/cannot be negative/i);
  });
});

describe("supplier credits", () => {
  test("applies credits to same-treasury, same-supplier, same-token orders with exact decimal math", () => {
    expect(subtractExactDecimals("1250.5000001", "250.5000001")).toBe(
      "1000.0000000",
    );
    expect(compareExactDecimals("100.00", "100")).toBe(0);

    const result = applySupplierCredits(
      SYNTHETIC_PURCHASE_ORDERS,
      SYNTHETIC_SUPPLIER_CREDITS,
      SYNTHETIC_CREDIT_APPLICATIONS,
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const po1001 = result.orderPayables.find((p) => p.orderId === "PO-1001");
    expect(po1001).toEqual({
      orderId: "PO-1001",
      treasury: "Primary Treasury",
      supplierId: "sup-acme",
      supplierName: "Acme Cloud",
      token: "USDC",
      quantity: "3",
      grossTokenAmount: "1250.5000001",
      appliedCreditAmount: "250.5000001",
      netPayableAmount: "1000.0000000",
      appliedCreditIds: ["CRD-101"],
    });

    const po1004 = result.orderPayables.find((p) => p.orderId === "PO-1004");
    expect(po1004?.netPayableAmount).toBe("13000.00");

    // R&D Treasury credit applies independently to R&D Treasury order PO-2001
    const po2001 = result.orderPayables.find((p) => p.orderId === "PO-2001");
    expect(po2001?.netPayableAmount).toBe("3000.00");

    // Consumed credits are no longer returned as available
    expect(getAvailableSupplierCredits(result.credits)).toEqual([]);

    // Post-credit payment templates preserve exact quantities and net amounts
    const postCredit = buildPostCreditPaymentTemplates(
      SYNTHETIC_PURCHASE_ORDERS,
      SYNTHETIC_SUPPLIER_CREDITS,
      SYNTHETIC_CREDIT_APPLICATIONS,
    );
    expect(postCredit.ok).toBe(true);
    if (!postCredit.ok) return;

    const primaryAcmeTemplate = postCredit.templates.find(
      (t) =>
        t.treasury === "Primary Treasury" && t.supplierId === "sup-acme",
    );
    expect(primaryAcmeTemplate?.quantity).toBe("6");
    expect(primaryAcmeTemplate?.amount).toBe("2049.4999999");
  });

  test("prevents reusing an already-applied credit or applying the same credit twice", () => {
    // Reusing in the same batch
    const duplicateInBatch = applySupplierCredits(
      SYNTHETIC_PURCHASE_ORDERS,
      SYNTHETIC_SUPPLIER_CREDITS,
      [
        { creditId: "CRD-101", orderId: "PO-1001" },
        { creditId: "CRD-101", orderId: "PO-1003" },
      ],
    );
    expect(duplicateInBatch.ok).toBe(false);
    if (!duplicateInBatch.ok) {
      expect(duplicateInBatch.error).toMatch(/cannot be reused/i);
    }

    // Reusing a credit after a prior application returned updated credit state
    const first = applySingleSupplierCredit(
      SYNTHETIC_PURCHASE_ORDERS,
      SYNTHETIC_SUPPLIER_CREDITS,
      "CRD-101",
      "PO-1001",
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    const second = applySingleSupplierCredit(
      SYNTHETIC_PURCHASE_ORDERS,
      first.credits,
      "CRD-101",
      "PO-1003",
    );
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.error).toMatch(/already been applied/i);
    }
  });

  test("prevents reducing the payable amount below zero (single credit or cumulative credits)", () => {
    const oversizedCredit: SupplierCredit = {
      id: "CRD-TOO-BIG",
      treasury: "Primary Treasury",
      supplierId: "sup-acme",
      supplierName: "Acme Cloud",
      token: "USDC",
      amount: "249.5000000", // PO-1002 is 249.4999999
      createdAt: "2026-06-12",
      reference: "CM-OVERSIZED",
    };

    const singleOverflow = applySingleSupplierCredit(
      SYNTHETIC_PURCHASE_ORDERS,
      [oversizedCredit],
      "CRD-TOO-BIG",
      "PO-1002",
    );
    expect(singleOverflow.ok).toBe(false);
    if (!singleOverflow.ok) {
      expect(singleOverflow.error).toMatch(/below zero/i);
    }

    // Two credits individually <= order amount, but cumulatively > order amount
    const splitCredits: SupplierCredit[] = [
      {
        id: "CRD-SPLIT-1",
        treasury: "Primary Treasury",
        supplierId: "sup-acme",
        supplierName: "Acme Cloud",
        token: "USDC",
        amount: "200.00",
        createdAt: "2026-06-12",
        reference: "CM-SPLIT-1",
      },
      {
        id: "CRD-SPLIT-2",
        treasury: "Primary Treasury",
        supplierId: "sup-acme",
        supplierName: "Acme Cloud",
        token: "USDC",
        amount: "50.00",
        createdAt: "2026-06-13",
        reference: "CM-SPLIT-2",
      },
    ];

    const cumulativeOverflow = applySupplierCredits(
      SYNTHETIC_PURCHASE_ORDERS,
      splitCredits,
      [
        { creditId: "CRD-SPLIT-1", orderId: "PO-1002" },
        { creditId: "CRD-SPLIT-2", orderId: "PO-1002" },
      ],
    );
    expect(cumulativeOverflow.ok).toBe(false);
    if (!cumulativeOverflow.ok) {
      expect(cumulativeOverflow.error).toMatch(/below zero/i);
    }
  });

  test("edge cases: rejects cross-treasury, mismatched token, mismatched supplier, and closed orders", () => {
    // Cross-treasury: CRD-103 is in R&D Treasury, PO-1001 is in Primary Treasury
    const crossTreasury = applySingleSupplierCredit(
      SYNTHETIC_PURCHASE_ORDERS,
      SYNTHETIC_SUPPLIER_CREDITS,
      "CRD-103",
      "PO-1001",
    );
    expect(crossTreasury.ok).toBe(false);
    if (!crossTreasury.ok) {
      expect(crossTreasury.error).toMatch(/Treasury mismatch/i);
    }

    // Token mismatch: CRD-102 is XLM, PO-1001 is USDC (with same supplier adjusted)
    const wrongTokenCredit: SupplierCredit = {
      id: "CRD-WRONG-TOKEN",
      treasury: "Primary Treasury",
      supplierId: "sup-acme",
      supplierName: "Acme Cloud",
      token: "XLM",
      amount: "100",
      createdAt: "2026-06-12",
      reference: "CM-XLM",
    };
    const tokenMismatch = applySingleSupplierCredit(
      SYNTHETIC_PURCHASE_ORDERS,
      [wrongTokenCredit],
      "CRD-WRONG-TOKEN",
      "PO-1001",
    );
    expect(tokenMismatch.ok).toBe(false);
    if (!tokenMismatch.ok) {
      expect(tokenMismatch.error).toMatch(/Token mismatch/i);
    }

    // Supplier mismatch: CRD-101 is sup-acme, PO-1006 is sup-horizon-ops
    const supplierMismatch = applySingleSupplierCredit(
      SYNTHETIC_PURCHASE_ORDERS,
      SYNTHETIC_SUPPLIER_CREDITS,
      "CRD-101",
      "PO-1006",
    );
    expect(supplierMismatch.ok).toBe(false);
    if (!supplierMismatch.ok) {
      expect(supplierMismatch.error).toMatch(/Supplier mismatch/i);
    }

    // Closed order: PO-1008 is closed
    const closedOrder = applySingleSupplierCredit(
      SYNTHETIC_PURCHASE_ORDERS,
      SYNTHETIC_SUPPLIER_CREDITS,
      "CRD-101",
      "PO-1008",
    );
    expect(closedOrder.ok).toBe(false);
    if (!closedOrder.ok) {
      expect(closedOrder.error).toMatch(/closed order/i);
    }
  });
});
