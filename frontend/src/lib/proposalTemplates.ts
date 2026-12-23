/**
 * Field values a template can carry. Shared across the proposal and
 * recurring-payment creation modals so a template saved in one is loadable
 * in the other — each modal just reads the fields it understands.
 */
export type ProposalTemplateFields = {
  recipient?: string;
  amount?: string;
  token?: string;
  description?: string;
  category?: string;
  kind?: string;
  interval?: string;
  cliff?: string;
  endDate?: string;
  cap?: string;
};

export type ProposalTemplate = {
  id: string;
  name: string;
  fields: ProposalTemplateFields;
  createdAt: string;
  updatedAt: string;
};

const TEMPLATES_KEY = "accord_proposal_templates";

export function getProposalTemplates(): ProposalTemplate[] {
  try {
    const raw = localStorage.getItem(TEMPLATES_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function persist(templates: ProposalTemplate[]): void {
  try {
    localStorage.setItem(TEMPLATES_KEY, JSON.stringify(templates));
  } catch {
    // localStorage might be unavailable or throw in restricted environments
  }
}

export function saveProposalTemplate(name: string, fields: ProposalTemplateFields): ProposalTemplate {
  const now = new Date().toISOString();
  const template: ProposalTemplate = {
    id: `template-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name,
    fields,
    createdAt: now,
    updatedAt: now,
  };
  persist([...getProposalTemplates(), template]);
  return template;
}

export function renameProposalTemplate(id: string, name: string): void {
  persist(
    getProposalTemplates().map((t) =>
      t.id === id ? { ...t, name, updatedAt: new Date().toISOString() } : t
    )
  );
}

export function deleteProposalTemplate(id: string): void {
  persist(getProposalTemplates().filter((t) => t.id !== id));
}

export type PurchaseOrderLine = {
  id: string;
  description: string;
  quantity: string;
  unitPrice: string;
};

export type PurchaseOrderDraftInput = {
  supplier: string;
  reference: string;
  token: string;
  lines: PurchaseOrderLine[];
};

export type PurchaseOrderCorrection = {
  lineId: string;
  fromQuantity: string;
  toQuantity: string;
  reason: string;
  changedAt: string;
};

export type PurchaseOrderDraft = PurchaseOrderDraftInput & {
  id: string;
  treasuryId: string;
  total: string;
  receivedQuantities: Record<string, string>;
  corrections: PurchaseOrderCorrection[];
  createdAt: string;
  updatedAt: string;
};

export type SupplierQuote = {
  id: string;
  treasuryId: string;
  supplier: string;
  reference: string;
  token: string;
  validThrough: string;
  lines: PurchaseOrderLine[];
};

export type QuoteComparison = {
  quote: SupplierQuote;
  comparable: boolean;
  total: string | null;
  missingLineIds: string[];
  extraLineIds: string[];
  quantityMismatchLineIds: string[];
  rank: number | null;
};

type ExactDecimal = { units: bigint; scale: number };

const PURCHASE_ORDERS_KEY = "accord_purchase_orders";

function parseExactDecimal(value: string): ExactDecimal {
  if (typeof value !== "string" || !/^\d+(?:\.\d+)?$/.test(value)) {
    throw new Error("Enter a nonnegative decimal amount without separators.");
  }
  const [whole, fraction = ""] = value.split(".");
  const normalizedFraction = fraction.replace(/0+$/, "");
  return {
    units: BigInt(whole + normalizedFraction),
    scale: normalizedFraction.length,
  };
}

function formatExactDecimal(value: ExactDecimal): string {
  const sign = value.units < 0n ? "-" : "";
  const absUnits = value.units < 0n ? -value.units : value.units;
  const digits = absUnits.toString().padStart(value.scale + 1, "0");
  if (value.scale === 0) return `${sign}${digits}`;
  const whole = digits.slice(0, -value.scale);
  const fraction = digits.slice(-value.scale).replace(/0+$/, "");
  return `${sign}${fraction ? `${whole}.${fraction}` : whole}`;
}

function addExactDecimals(a: ExactDecimal, b: ExactDecimal): ExactDecimal {
  const scale = Math.max(a.scale, b.scale);
  return {
    units:
      a.units * 10n ** BigInt(scale - a.scale) +
      b.units * 10n ** BigInt(scale - b.scale),
    scale,
  };
}

function multiplyExactDecimals(a: ExactDecimal, b: ExactDecimal): ExactDecimal {
  return { units: a.units * b.units, scale: a.scale + b.scale };
}

function compareExactDecimals(a: ExactDecimal, b: ExactDecimal): number {
  const scale = Math.max(a.scale, b.scale);
  const left = a.units * 10n ** BigInt(scale - a.scale);
  const right = b.units * 10n ** BigInt(scale - b.scale);
  return left < right ? -1 : left > right ? 1 : 0;
}

function calculateOrderTotal(lines: PurchaseOrderLine[]): string {
  return formatExactDecimal(
    lines.reduce(
      (total, line) =>
        addExactDecimals(
          total,
          multiplyExactDecimals(
            parseExactDecimal(line.quantity),
            parseExactDecimal(line.unitPrice),
          ),
        ),
      { units: 0n, scale: 0 },
    ),
  );
}

function requiredPurchaseOrderField(value: string, field: string): void {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${field} is required.`);
  }
}

function validatePurchaseOrderLines(lines: PurchaseOrderLine[]): void {
  if (!Array.isArray(lines) || lines.length === 0) {
    throw new Error("A purchase order must include at least one line.");
  }
  const ids = new Set<string>();
  for (const line of lines) {
    requiredPurchaseOrderField(line.id, "Line ID");
    requiredPurchaseOrderField(line.description, "Line description");
    if (ids.has(line.id)) throw new Error("Purchase order line IDs must be unique.");
    ids.add(line.id);
    if (parseExactDecimal(line.quantity).units <= 0n) {
      throw new Error("Line quantities must be positive.");
    }
    parseExactDecimal(line.unitPrice);
  }
}

function purchaseOrdersStorageKey(treasuryId: string): string {
  requiredPurchaseOrderField(treasuryId, "Treasury");
  return `${PURCHASE_ORDERS_KEY}:${encodeURIComponent(treasuryId)}`;
}

function isStoredPurchaseOrder(
  value: unknown,
  treasuryId: string,
): value is PurchaseOrderDraft {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  return (
    "id" in value &&
    typeof value.id === "string" &&
    "treasuryId" in value &&
    value.treasuryId === treasuryId &&
    "supplier" in value &&
    typeof value.supplier === "string" &&
    "reference" in value &&
    typeof value.reference === "string" &&
    "token" in value &&
    typeof value.token === "string" &&
    "lines" in value &&
    Array.isArray(value.lines) &&
    value.lines.every(
      (line) =>
        typeof line === "object" &&
        line !== null &&
        "id" in line &&
        typeof line.id === "string" &&
        "description" in line &&
        typeof line.description === "string" &&
        "quantity" in line &&
        typeof line.quantity === "string" &&
        "unitPrice" in line &&
        typeof line.unitPrice === "string",
    ) &&
    "total" in value &&
    typeof value.total === "string" &&
    "receivedQuantities" in value &&
    typeof value.receivedQuantities === "object" &&
    value.receivedQuantities !== null &&
    !Array.isArray(value.receivedQuantities) &&
    "corrections" in value &&
    Array.isArray(value.corrections) &&
    "createdAt" in value &&
    typeof value.createdAt === "string" &&
    "updatedAt" in value &&
    typeof value.updatedAt === "string"
  );
}

function readPurchaseOrders(treasuryId: string): PurchaseOrderDraft[] {
  const raw = localStorage.getItem(purchaseOrdersStorageKey(treasuryId));
  if (!raw) return [];
  const orders: unknown = JSON.parse(raw);
  if (!Array.isArray(orders) || !orders.every((order) => isStoredPurchaseOrder(order, treasuryId))) {
    throw new Error("Stored purchase orders are malformed or belong to another treasury.");
  }
  return orders;
}

function writePurchaseOrders(treasuryId: string, orders: PurchaseOrderDraft[]): void {
  localStorage.setItem(purchaseOrdersStorageKey(treasuryId), JSON.stringify(orders));
}

function makePurchaseOrderId(): string {
  return `purchase-order-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function persistUpdatedOrder(
  treasuryId: string,
  updated: PurchaseOrderDraft,
): PurchaseOrderDraft {
  const orders = readPurchaseOrders(treasuryId);
  const index = orders.findIndex((order) => order.id === updated.id);
  if (index < 0) throw new Error("Purchase order was not found for this treasury.");
  orders[index] = updated;
  writePurchaseOrders(treasuryId, orders);
  return updated;
}

export function getPurchaseOrderDrafts(treasuryId: string): PurchaseOrderDraft[] {
  return readPurchaseOrders(treasuryId);
}

export function createPurchaseOrderDraft(
  treasuryId: string,
  input: PurchaseOrderDraftInput,
): PurchaseOrderDraft {
  requiredPurchaseOrderField(input.supplier, "Supplier");
  requiredPurchaseOrderField(input.reference, "Reference");
  requiredPurchaseOrderField(input.token, "Token");
  validatePurchaseOrderLines(input.lines);

  const now = new Date().toISOString();
  const draft: PurchaseOrderDraft = {
    ...input,
    id: makePurchaseOrderId(),
    treasuryId,
    total: calculateOrderTotal(input.lines),
    receivedQuantities: Object.fromEntries(input.lines.map((line) => [line.id, "0"])),
    corrections: [],
    createdAt: now,
    updatedAt: now,
  };
  writePurchaseOrders(treasuryId, [...readPurchaseOrders(treasuryId), draft]);
  return draft;
}

export function recordPurchaseOrderDelivery(
  treasuryId: string,
  orderId: string,
  lineId: string,
  quantity: string,
): PurchaseOrderDraft {
  const order = readPurchaseOrders(treasuryId).find((candidate) => candidate.id === orderId);
  if (!order) throw new Error("Purchase order was not found for this treasury.");
  const line = order.lines.find((candidate) => candidate.id === lineId);
  if (!line) throw new Error("Purchase order line was not found.");
  const delivery = parseExactDecimal(quantity);
  if (delivery.units <= 0n) throw new Error("Delivery quantities must be positive.");

  const received = parseExactDecimal(order.receivedQuantities[lineId] ?? "0");
  const updatedReceived = addExactDecimals(received, delivery);
  if (compareExactDecimals(updatedReceived, parseExactDecimal(line.quantity)) > 0) {
    throw new Error("Delivery exceeds the ordered quantity.");
  }
  return persistUpdatedOrder(treasuryId, {
    ...order,
    receivedQuantities: {
      ...order.receivedQuantities,
      [lineId]: formatExactDecimal(updatedReceived),
    },
    updatedAt: new Date().toISOString(),
  });
}

export function correctPurchaseOrderDelivery(
  treasuryId: string,
  orderId: string,
  lineId: string,
  receivedQuantity: string,
  reason: string,
): PurchaseOrderDraft {
  requiredPurchaseOrderField(reason, "Correction reason");
  const order = readPurchaseOrders(treasuryId).find((candidate) => candidate.id === orderId);
  if (!order) throw new Error("Purchase order was not found for this treasury.");
  const line = order.lines.find((candidate) => candidate.id === lineId);
  if (!line) throw new Error("Purchase order line was not found.");
  const corrected = parseExactDecimal(receivedQuantity);
  const previous = parseExactDecimal(order.receivedQuantities[lineId] ?? "0");
  if (compareExactDecimals(corrected, parseExactDecimal(line.quantity)) > 0) {
    throw new Error("Received quantity cannot exceed the ordered quantity.");
  }
  if (compareExactDecimals(corrected, previous) === 0) {
    throw new Error("Correction must change the received quantity.");
  }

  return persistUpdatedOrder(treasuryId, {
    ...order,
    receivedQuantities: {
      ...order.receivedQuantities,
      [lineId]: formatExactDecimal(corrected),
    },
    corrections: [
      ...order.corrections,
      {
        lineId,
        fromQuantity: formatExactDecimal(previous),
        toQuantity: formatExactDecimal(corrected),
        reason: reason.trim(),
        changedAt: new Date().toISOString(),
      },
    ],
    updatedAt: new Date().toISOString(),
  });
}

function validCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function dateInTimeZone(value: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(value);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === type)?.value;
  const year = part("year");
  const month = part("month");
  const day = part("day");
  if (!year || !month || !day) throw new Error("Could not determine the date in this time zone.");
  return `${year}-${month}-${day}`;
}

export function isSupplierQuoteExpired(
  quote: SupplierQuote,
  now: Date,
  timeZone: string,
): boolean {
  if (!validCalendarDate(quote.validThrough)) {
    throw new Error("Quote validity must be a valid last-valid calendar date.");
  }
  if (Number.isNaN(now.getTime())) throw new Error("Current date is invalid.");
  return dateInTimeZone(now, timeZone) > quote.validThrough;
}

export function getSelectableSupplierQuotes(
  treasuryId: string,
  quotes: SupplierQuote[],
  now: Date,
  timeZone: string,
): SupplierQuote[] {
  return quotes.filter(
    (quote) =>
      quote.treasuryId === treasuryId && !isSupplierQuoteExpired(quote, now, timeZone),
  );
}

export function compareSupplierQuotes(
  treasuryId: string,
  quotes: SupplierQuote[],
  requestedLines: Pick<PurchaseOrderLine, "id" | "quantity">[],
  token: string,
): QuoteComparison[] {
  const requested = new Map(requestedLines.map((line) => [line.id, parseExactDecimal(line.quantity)]));
  const comparisons = quotes
    .filter((quote) => quote.treasuryId === treasuryId)
    .map((quote) => {
    const quoted = new Map(quote.lines.map((line) => [line.id, line]));
    const missingLineIds = [...requested.keys()].filter((id) => !quoted.has(id));
    const extraLineIds = [...quoted.keys()].filter((id) => !requested.has(id));
    const quantityMismatchLineIds = [...requested.entries()]
      .filter(([id, quantity]) => {
        const quoteLine = quoted.get(id);
        return quoteLine && compareExactDecimals(quantity, parseExactDecimal(quoteLine.quantity)) !== 0;
      })
      .map(([id]) => id);
    const comparable =
      quote.token === token &&
      missingLineIds.length === 0 &&
      extraLineIds.length === 0 &&
      quantityMismatchLineIds.length === 0;
    return {
      quote,
      comparable,
      total: comparable ? calculateOrderTotal(quote.lines) : null,
      missingLineIds,
      extraLineIds,
      quantityMismatchLineIds,
      rank: null as number | null,
    };
    });

  comparisons
    .filter((comparison) => comparison.comparable)
    .sort((a, b) => {
      if (a.total === null || b.total === null) {
        throw new Error("Cannot rank an incomparable supplier quotation.");
      }
      const totalOrder = compareExactDecimals(
        parseExactDecimal(a.total),
        parseExactDecimal(b.total),
      );
      return totalOrder || a.quote.supplier.localeCompare(b.quote.supplier);
    })
    .forEach((comparison, index) => {
      comparison.rank = index + 1;
    });
  return comparisons;
}

export type InvoiceRegisterRow = {
  invoiceId: string;
  supplier: string;
  token: string;
  orderId: string;
  lineId: string;
  quantity: string;
  unitPrice: string;
};

export type InvoiceMatchResult = {
  status: "matched" | "unresolved";
  invoiceId: string;
  orderId: string;
  lineId: string;
  supplier: string;
  token: string;
  reasons: string[];
  quantityDifference: string | null;
  priceDifference: string | null;
  invoicedAmount: string | null;
};

function subtractExactDecimals(a: ExactDecimal, b: ExactDecimal): ExactDecimal {
  const scale = Math.max(a.scale, b.scale);
  return {
    units:
      a.units * 10n ** BigInt(scale - a.scale) -
      b.units * 10n ** BigInt(scale - b.scale),
    scale,
  };
}

export function matchInvoiceRegisterRows(
  treasuryId: string,
  orders: PurchaseOrderDraft[],
  rows: InvoiceRegisterRow[],
): InvoiceMatchResult[] {
  const scopedOrders = orders.filter((order) => order.treasuryId === treasuryId);
  const refCounts = new Map<string, number>();
  for (const row of rows) {
    const key = `${row.orderId}\u0000${row.lineId}`;
    refCounts.set(key, (refCounts.get(key) ?? 0) + 1);
  }

  return rows.map((row) => {
    const reasons: string[] = [];
    const base = {
      invoiceId: row.invoiceId,
      orderId: row.orderId,
      lineId: row.lineId,
      supplier: row.supplier,
      token: row.token,
    };

    const required: Array<[string, string]> = [
      [row.invoiceId, "invoiceId"],
      [row.supplier, "supplier"],
      [row.token, "token"],
      [row.orderId, "orderId"],
      [row.lineId, "lineId"],
      [row.quantity, "quantity"],
      [row.unitPrice, "unitPrice"],
    ];
    for (const [value, field] of required) {
      if (typeof value !== "string" || !value.trim()) reasons.push(`Missing ${field}.`);
    }

    let quantity: ExactDecimal | null = null;
    let unitPrice: ExactDecimal | null = null;
    if (row.quantity?.trim()) {
      try {
        quantity = parseExactDecimal(row.quantity);
      } catch {
        reasons.push("Invalid quantity.");
      }
    }
    if (row.unitPrice?.trim()) {
      try {
        unitPrice = parseExactDecimal(row.unitPrice);
      } catch {
        reasons.push("Invalid unit price.");
      }
    }

    const key = `${row.orderId}\u0000${row.lineId}`;
    if ((refCounts.get(key) ?? 0) > 1) {
      reasons.push("Ambiguous order/line reference: multiple invoice rows match the same order line.");
    }

    const matchingOrders = scopedOrders.filter((order) => order.id === row.orderId);
    if (matchingOrders.length === 0) {
      reasons.push("Order reference not found for this treasury.");
    } else if (matchingOrders.length > 1) {
      reasons.push("Ambiguous order reference: multiple orders match.");
    }

    const order = matchingOrders.length === 1 ? matchingOrders[0] : null;
    const line = order?.lines.find((candidate) => candidate.id === row.lineId) ?? null;
    if (order && !line) {
      reasons.push("Line reference not found on the referenced order.");
    }
    if (order && row.supplier !== order.supplier) {
      reasons.push("Supplier does not match the referenced order.");
    }
    if (order && row.token !== order.token) {
      reasons.push("Token does not match the referenced order.");
    }

    if (reasons.length > 0 || !order || !line || !quantity || !unitPrice) {
      return {
        ...base,
        status: "unresolved" as const,
        reasons,
        quantityDifference: null,
        priceDifference: null,
        invoicedAmount: null,
      };
    }

    const received = parseExactDecimal(order.receivedQuantities[line.id] ?? "0");
    return {
      ...base,
      status: "matched" as const,
      reasons: [],
      quantityDifference: formatExactDecimal(subtractExactDecimals(quantity, received)),
      priceDifference: formatExactDecimal(
        subtractExactDecimals(unitPrice, parseExactDecimal(line.unitPrice)),
      ),
      invoicedAmount: formatExactDecimal(multiplyExactDecimals(quantity, unitPrice)),
    };
  });
}

export const SYNTHETIC_PURCHASE_ORDER_EXAMPLE: {
  treasuryId: string;
  order: PurchaseOrderDraftInput;
  quotes: SupplierQuote[];
  timeZone: string;
} = {
  treasuryId: "treasury-demo",
  order: {
    supplier: "Example Office Supply",
    reference: "PO-DEMO-001",
    token: "USDC",
    lines: [
      { id: "paper", description: "Recycled paper", quantity: "2.5", unitPrice: "4.20" },
      { id: "pens", description: "Blue pens", quantity: "3", unitPrice: "1.10" },
    ],
  },
  quotes: [
    {
      id: "quote-demo-complete",
      treasuryId: "treasury-demo",
      supplier: "Example Office Supply",
      reference: "Q-DEMO-01",
      token: "USDC",
      validThrough: "2026-12-20",
      lines: [
        { id: "paper", description: "Recycled paper", quantity: "2.5", unitPrice: "4.20" },
        { id: "pens", description: "Blue pens", quantity: "3", unitPrice: "1.10" },
      ],
    },
    {
      id: "quote-demo-missing-line",
      treasuryId: "treasury-demo",
      supplier: "Incomplete Supplier",
      reference: "Q-DEMO-02",
      token: "USDC",
      validThrough: "2026-12-20",
      lines: [
        { id: "paper", description: "Recycled paper", quantity: "2.5", unitPrice: "4.00" },
      ],
    },
  ],
  timeZone: "America/New_York",
};

export type SupplierPaymentDraftLine = {
  invoiceId: string;
  orderId: string;
  lineId: string;
  quantity: string;
  unitPrice: string;
  amount: string;
};

export type SupplierPaymentDraft = {
  treasuryId: string;
  supplier: string;
  token: string;
  lines: SupplierPaymentDraftLine[];
  total: string;
  excluded: Array<{
    invoiceId: string;
    orderId: string;
    lineId: string;
    reasons: string[];
  }>;
  requiresReviewBeforeProposal: true;
};

export function buildSupplierPaymentDrafts(
  treasuryId: string,
  orders: PurchaseOrderDraft[],
  rows: InvoiceRegisterRow[],
): SupplierPaymentDraft[] {
  const matches = matchInvoiceRegisterRows(treasuryId, orders, rows);
  const grouped = new Map<string, SupplierPaymentDraft>();

  matches.forEach((match, index) => {
    const row = rows[index];
    const key = `${match.supplier}\u0000${match.token}`;
    const existing = grouped.get(key) ?? {
      treasuryId,
      supplier: match.supplier,
      token: match.token,
      lines: [] as SupplierPaymentDraftLine[],
      total: "0",
      excluded: [] as SupplierPaymentDraft["excluded"],
      requiresReviewBeforeProposal: true as const,
    };

    const isDisputed =
      match.status !== "matched" ||
      match.quantityDifference !== "0" ||
      match.priceDifference !== "0";

    if (isDisputed) {
      const reasons =
        match.reasons.length > 0
          ? match.reasons
          : [
              ...(match.quantityDifference !== "0"
                ? [`Quantity difference requires review (${match.quantityDifference}).`]
                : []),
              ...(match.priceDifference !== "0"
                ? [`Price difference requires review (${match.priceDifference}).`]
                : []),
            ];
      existing.excluded.push({
        invoiceId: match.invoiceId,
        orderId: match.orderId,
        lineId: match.lineId,
        reasons,
      });
    } else {
      const quantity = normalizeExact(row.quantity);
      const unitPrice = normalizeExact(row.unitPrice);
      const amount = formatExactDecimal(
        multiplyExactDecimals(parseExactDecimal(quantity), parseExactDecimal(unitPrice)),
      );
      existing.lines.push({
        invoiceId: match.invoiceId,
        orderId: match.orderId,
        lineId: match.lineId,
        quantity,
        unitPrice,
        amount,
      });
      existing.total = formatExactDecimal(
        addExactDecimals(parseExactDecimal(existing.total), parseExactDecimal(amount)),
      );
    }

    grouped.set(key, existing);
  });

  return [...grouped.values()].filter(
    (draft) => draft.lines.length > 0 || draft.excluded.length > 0,
  );
}

function normalizeExact(value: string): string {
  return formatExactDecimal(parseExactDecimal(value));
}

export const SYNTHETIC_SUPPLIER_PAYMENT_DRAFT_EXAMPLE = {
  treasuryId: "treasury-demo",
  order: {
    ...SYNTHETIC_PURCHASE_ORDER_EXAMPLE.order,
  },
  deliveries: [
    { lineId: "paper", quantity: "2.5" },
    { lineId: "pens", quantity: "2" },
  ],
  invoiceRows: [
    {
      invoiceId: "INV-100",
      supplier: "Example Office Supply",
      token: "USDC",
      orderId: "",
      lineId: "paper",
      quantity: "2.5",
      unitPrice: "4.20",
    },
    {
      invoiceId: "INV-100",
      supplier: "Example Office Supply",
      token: "USDC",
      orderId: "",
      lineId: "pens",
      quantity: "3",
      unitPrice: "1.50",
    },
  ] as InvoiceRegisterRow[],
};

export const SYNTHETIC_INVOICE_RECONCILIATION_EXAMPLE = {
  treasuryId: "treasury-demo",
  order: {
    ...SYNTHETIC_PURCHASE_ORDER_EXAMPLE.order,
  },
  deliveries: [
    { lineId: "paper", quantity: "2.5" },
    { lineId: "pens", quantity: "2" },
  ],
  invoiceRows: [
    {
      invoiceId: "INV-001",
      supplier: "Example Office Supply",
      token: "USDC",
      orderId: "",
      lineId: "paper",
      quantity: "2.5",
      unitPrice: "4.20",
    },
    {
      invoiceId: "INV-001",
      supplier: "Example Office Supply",
      token: "USDC",
      orderId: "",
      lineId: "pens",
      quantity: "3",
      unitPrice: "1.50",
    },
    {
      invoiceId: "INV-002",
      supplier: "Example Office Supply",
      token: "USDC",
      orderId: "",
      lineId: "paper",
      quantity: "1",
      unitPrice: "4.20",
    },
  ] as InvoiceRegisterRow[],
};
