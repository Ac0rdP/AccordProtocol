import { beforeEach, describe, expect, it } from "vitest";
import {
  compareSupplierQuotes,
  correctPurchaseOrderDelivery,
  createPurchaseOrderDraft,
  getPurchaseOrderDrafts,
  getSelectableSupplierQuotes,
  isSupplierQuoteExpired,
  matchInvoiceRegisterRows,
  recordPurchaseOrderDelivery,
  SYNTHETIC_INVOICE_RECONCILIATION_EXAMPLE,
  SYNTHETIC_PURCHASE_ORDER_EXAMPLE,
  type SupplierQuote,
} from "../proposalTemplates";

beforeEach(() => {
  localStorage.clear();
});

describe("purchase order drafts", () => {
  it("calculates exact totals and keeps suppliers scoped to their treasury", () => {
    const example = SYNTHETIC_PURCHASE_ORDER_EXAMPLE;
    const order = createPurchaseOrderDraft(example.treasuryId, example.order);

    expect(order.total).toBe("13.8");
    expect(getPurchaseOrderDrafts(example.treasuryId)).toEqual([order]);
    expect(getPurchaseOrderDrafts("another-treasury")).toEqual([]);
  });

  it("rejects nonpositive quantities", () => {
    expect(() =>
      createPurchaseOrderDraft("treasury", {
        ...SYNTHETIC_PURCHASE_ORDER_EXAMPLE.order,
        lines: [{ id: "bad", description: "Invalid", quantity: "0", unitPrice: "1" }],
      }),
    ).toThrow("Line quantities must be positive.");
  });

  it("does not round fractional quantity-price products through floating point", () => {
    const order = createPurchaseOrderDraft("treasury", {
      ...SYNTHETIC_PURCHASE_ORDER_EXAMPLE.order,
      lines: [
        { id: "first", description: "First", quantity: "0.1", unitPrice: "0.2" },
        { id: "second", description: "Second", quantity: "0.2", unitPrice: "0.1" },
      ],
    });

    expect(order.total).toBe("0.04");
  });
});

describe("partial deliveries", () => {
  it("tracks partial receipts, rejects over-delivery, and records reasoned corrections", () => {
    const order = createPurchaseOrderDraft("treasury", {
      ...SYNTHETIC_PURCHASE_ORDER_EXAMPLE.order,
      lines: [
        { id: "paper", description: "Paper", quantity: "1", unitPrice: "2.50" },
      ],
    });

    recordPurchaseOrderDelivery("treasury", order.id, "paper", "0.4");
    const partial = recordPurchaseOrderDelivery("treasury", order.id, "paper", "0.6");
    expect(partial.receivedQuantities.paper).toBe("1");
    expect(() =>
      recordPurchaseOrderDelivery("treasury", order.id, "paper", "0.01"),
    ).toThrow("Delivery exceeds the ordered quantity.");

    const corrected = correctPurchaseOrderDelivery(
      "treasury",
      order.id,
      "paper",
      "0.9",
      "One item was damaged on arrival",
    );
    expect(corrected.receivedQuantities.paper).toBe("0.9");
    expect(corrected.corrections[0]).toMatchObject({
      fromQuantity: "1",
      toQuantity: "0.9",
      reason: "One item was damaged on arrival",
    });
  });
});

describe("supplier quotations", () => {
  it("ranks only quotes matching every requested line and the token", () => {
    const example = SYNTHETIC_PURCHASE_ORDER_EXAMPLE;
    const { quotes, order } = example;
    const cheaper: SupplierQuote = {
      ...quotes[0],
      id: "quote-cheaper",
      supplier: "Cheaper Supplier",
      lines: [
        { ...quotes[0].lines[0], unitPrice: "4" },
        { ...quotes[0].lines[1], unitPrice: "1" },
      ],
    };
    const comparisons = compareSupplierQuotes(
      example.treasuryId,
      [quotes[0], cheaper, quotes[1], { ...cheaper, id: "quote-other-token", token: "XLM" }],
      order.lines,
      order.token,
    );

    expect(comparisons.map(({ quote, rank }) => [quote.id, rank])).toEqual([
      ["quote-demo-complete", 2],
      ["quote-cheaper", 1],
      ["quote-demo-missing-line", null],
      ["quote-other-token", null],
    ]);
    expect(comparisons[2].missingLineIds).toEqual(["pens"]);
    expect(comparisons[3].comparable).toBe(false);
    expect(
      compareSupplierQuotes(
        "another-treasury",
        [quotes[0]],
        order.lines,
        order.token,
      ),
    ).toEqual([]);
  });

  it("expires at midnight in the configured zone and filters expired offers", () => {
    const quote = SYNTHETIC_PURCHASE_ORDER_EXAMPLE.quotes[0];
    const { timeZone } = SYNTHETIC_PURCHASE_ORDER_EXAMPLE;
    const justBeforeMidnight = new Date("2026-12-21T04:59:59.999Z");
    const atMidnight = new Date("2026-12-21T05:00:00.000Z");

    expect(isSupplierQuoteExpired(quote, justBeforeMidnight, timeZone)).toBe(false);
    expect(isSupplierQuoteExpired(quote, atMidnight, timeZone)).toBe(true);
    expect(getSelectableSupplierQuotes("treasury-demo", [quote], atMidnight, timeZone)).toEqual([]);
  });
});

describe("invoice reconciliation", () => {
  it("joins by explicit order/line refs, separates price and quantity differences, and leaves ambiguity unresolved", () => {
    const example = SYNTHETIC_INVOICE_RECONCILIATION_EXAMPLE;
    let order = createPurchaseOrderDraft(example.treasuryId, example.order);
    for (const delivery of example.deliveries) {
      order = recordPurchaseOrderDelivery(
        example.treasuryId,
        order.id,
        delivery.lineId,
        delivery.quantity,
      );
    }

    const rows = example.invoiceRows.map((row) => ({ ...row, orderId: order.id }));
    rows[1] = { ...rows[1], unitPrice: "1.00" };
    const results = matchInvoiceRegisterRows(example.treasuryId, [order], rows);

    expect(results[1]).toMatchObject({
      status: "matched",
      invoiceId: "INV-001",
      orderId: order.id,
      lineId: "pens",
      quantityDifference: "1",
      priceDifference: "-0.1",
      invoicedAmount: "3",
    });
    expect(results[0].status).toBe("unresolved");
    expect(results[0].reasons).toContain(
      "Ambiguous order/line reference: multiple invoice rows match the same order line.",
    );
    expect(results[0].priceDifference).toBeNull();

    expect(
      matchInvoiceRegisterRows("another-treasury", [order], [{ ...rows[1] }])[0],
    ).toMatchObject({
      status: "unresolved",
      reasons: ["Order reference not found for this treasury."],
    });
  });
});
