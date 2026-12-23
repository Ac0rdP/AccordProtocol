import assert from "node:assert/strict";
import { test } from "node:test";
import { matchInvoiceRegisterRows, SYNTHETIC_FIXTURE } from "./validate-invoice-register.mjs";

test("matches by explicit order/line ref and reports price/quantity differences separately", () => {
  const result = matchInvoiceRegisterRows(
    SYNTHETIC_FIXTURE.treasuryId,
    SYNTHETIC_FIXTURE.orders,
    [SYNTHETIC_FIXTURE.invoiceRows[0]],
  );
  assert.equal(result.length, 1);
  assert.deepEqual(result[0], {
    status: "matched",
    invoiceId: "INV-001",
    orderId: "PO-001",
    lineId: "pens",
    supplier: "Example Office Supply",
    token: "USDC",
    reasons: [],
    quantityDifference: "1",      // invoiced 3 - received 2
    priceDifference: "0.4",       // 1.50 - 1.10
    invoicedAmount: "4.5",        // exact, no float rounding
  });
});

test("leaves ambiguous duplicate order/line references unresolved (edge case)", () => {
  const result = matchInvoiceRegisterRows(
    SYNTHETIC_FIXTURE.treasuryId,
    SYNTHETIC_FIXTURE.orders,
    SYNTHETIC_FIXTURE.invoiceRows.slice(1),
  );
  assert.equal(result.length, 2);
  for (const row of result) {
    assert.equal(row.status, "unresolved");
    assert.ok(row.reasons.some((r) => r.includes("Ambiguous order/line reference")));
    assert.equal(row.quantityDifference, null);
    assert.equal(row.priceDifference, null);
  }
});

test("keeps supplier/treasury separate and preserves exact amounts", () => {
  const orders = [
    { ...SYNTHETIC_FIXTURE.orders[0], treasuryId: "other-treasury" },
  ];
  const result = matchInvoiceRegisterRows("treasury-demo", orders, [SYNTHETIC_FIXTURE.invoiceRows[0]]);
  assert.equal(result[0].status, "unresolved");
  assert.ok(result[0].reasons.includes("Order reference not found for this treasury."));

  const exact = matchInvoiceRegisterRows("t", [
    { id: "O", treasuryId: "t", supplier: "S", token: "USDC", lines: [{ id: "l", description: "x", quantity: "1", unitPrice: "0.30" }], receivedQuantities: { l: "1" } },
  ], [
    { invoiceId: "I", supplier: "S", token: "USDC", orderId: "O", lineId: "l", quantity: "1", unitPrice: "0.10" },
  ]);
  assert.equal(exact[0].priceDifference, "-0.2");
  assert.equal(exact[0].invoicedAmount, "0.1");
});

import { buildSupplierPaymentDrafts, SYNTHETIC_PAYMENT_DRAFT_FIXTURE } from "./validate-invoice-register.mjs";

test("builds supplier payment draft from matched lines only and excludes disputed lines for review", () => {
  const drafts = buildSupplierPaymentDrafts(
    SYNTHETIC_PAYMENT_DRAFT_FIXTURE.treasuryId,
    SYNTHETIC_PAYMENT_DRAFT_FIXTURE.orders,
    SYNTHETIC_PAYMENT_DRAFT_FIXTURE.invoiceRows,
  );
  assert.deepEqual(drafts, [
    {
      treasuryId: "treasury-demo",
      supplier: "Example Office Supply",
      token: "USDC",
      lines: [
        {
          invoiceId: "INV-100",
          orderId: "PO-001",
          lineId: "paper",
          quantity: "2.5",
          unitPrice: "4.2",
          amount: "10.5",
        },
      ],
      total: "10.5",
      excluded: [
        {
          invoiceId: "INV-100",
          orderId: "PO-001",
          lineId: "pens",
          reasons: [
            "Quantity difference requires review (1).",
            "Price difference requires review (0.4).",
          ],
        },
      ],
      requiresReviewBeforeProposal: true,
    },
  ]);
});

test("keeps supplier drafts treasury-scoped (edge case)", () => {
  const drafts = buildSupplierPaymentDrafts(
    "other-treasury",
    SYNTHETIC_PAYMENT_DRAFT_FIXTURE.orders,
    SYNTHETIC_PAYMENT_DRAFT_FIXTURE.invoiceRows,
  );
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].lines.length, 0);
  assert.equal(drafts[0].excluded[0].reasons[0], "Order reference not found for this treasury.");
  assert.equal(drafts[0].requiresReviewBeforeProposal, true);
});
