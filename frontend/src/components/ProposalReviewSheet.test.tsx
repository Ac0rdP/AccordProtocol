import React from "react";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import type { Proposal } from "../types/accord";
import { ProposalReviewSheet } from "./ProposalReviewSheet";
import { latestLedger } from "../lib/latestLedger";

// Synthetic fixture: made-up addresses, no live treasury.
const RECIPIENT = "GDHU6WRG4IEQXM5NZ4BMPKOXHW76MZM4Y2IEMFDVXBSDP6SJY4IQDNC";
const TOKEN = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const PROPOSER = "GD5JDFYKNL23W2CQOXW6V57JMGDUQMK2M27B2L67MQK7Y65J42B67I7J";

const proposal: Proposal = {
  id: 42,
  kind: "transfer",
  to: "GDHU…QDNC",
  amount: "12,345,678,901,234.5678901",
  rawAmount: "123456789012345678901",
  tokenAddress: TOKEN,
  recipientAddress: RECIPIENT,
  token: "USDC",
  description: "Quarterly grant",
  approvals: 1,
  threshold: 2,
  status: "pending",
  deadline: "Jul 4, 2026",
  deadlineTs: 1783123200,
  createdAt: "Jun 27, 2026",
  proposer: PROPOSER,
  userHasApproved: false,
  approverAddresses: [PROPOSER],
};

describe("ProposalReviewSheet (#1254)", () => {
  test("prints full addresses, the raw amount and the ledger, labelled as a historical snapshot", () => {
    render(
      <ProposalReviewSheet
        proposal={proposal}
        ledger={51234567}
        capturedAt={new Date("2026-03-01T12:00:00.000Z")}
        contractId="CD4YAMHZETIO3GTHP4JB3SF2LQFQMZ6MW5FUNCTMXYGOVN6AAXDBQKJS"
      />,
    );
    const sheet = screen.getByTestId("proposal-review-sheet");
    expect(within(sheet).getByText("Historical snapshot")).toBeInTheDocument();
    expect(sheet).toHaveTextContent("Ledger 51234567 · captured 2026-03-01T12:00:00.000Z");
    // Full values, never the shortened `to` display form.
    expect(within(sheet).getByText(RECIPIENT)).toBeInTheDocument();
    expect(within(sheet).getByText(TOKEN)).toBeInTheDocument();
    expect(within(sheet).getAllByText(PROPOSER)).toHaveLength(2);
    expect(within(sheet).getByText("123456789012345678901")).toBeInTheDocument();
    expect(sheet).not.toHaveTextContent("GDHU…QDNC");
  });

  test("long values wrap instead of being clipped or truncated", () => {
    render(<ProposalReviewSheet proposal={proposal} ledger={1} capturedAt={new Date(0)} />);
    const value = screen.getByText(RECIPIENT);
    expect(value.className).toContain("break-all");
    expect(value.className).not.toMatch(/truncate|overflow-hidden|text-ellipsis/);
  });

  test("starts no action: no buttons, links or form controls", () => {
    render(<ProposalReviewSheet proposal={proposal} ledger={null} capturedAt={new Date(0)} />);
    const sheet = screen.getByTestId("proposal-review-sheet");
    expect(within(sheet).queryAllByRole("button")).toHaveLength(0);
    expect(within(sheet).queryAllByRole("link")).toHaveLength(0);
    expect(sheet).toHaveTextContent("Ledger unknown");
  });

  test("falls back when the raw amount was not recorded", () => {
    render(
      <ProposalReviewSheet
        proposal={{ ...proposal, rawAmount: undefined, approverAddresses: [] }}
        ledger={7}
        capturedAt={new Date(0)}
      />,
    );
    expect(screen.getByText("not recorded")).toBeInTheDocument();
    expect(screen.getByText("None recorded.")).toBeInTheDocument();
  });

  test("latestLedger picks the highest ledger and ignores events without one", () => {
    expect(latestLedger([])).toBeNull();
    expect(latestLedger([{ ledger: 5 }, {}, { ledger: 9 }, { ledger: 3 }])).toBe(9);
  });
});
