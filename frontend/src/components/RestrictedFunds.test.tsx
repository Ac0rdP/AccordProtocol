import React from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { RestrictedFunds } from "./RestrictedFunds";
import { downloadCsv } from "../lib/analytics";

vi.mock("../lib/analytics", () => ({ downloadCsv: vi.fn() }));

test("allocates a synthetic deposit across the selected same-token funds", () => {
  render(<RestrictedFunds />);
  fireEvent.click(screen.getByText("Allocate deposit"));
  expect(
    screen.getByRole("link", { name: "deposit:synthetic-deposit-1:training" }),
  ).toBeTruthy();
  expect(screen.getByText("100 USDC")).toBeTruthy();
});

test("assigns executed spending and displays the out-of-period warning", () => {
  render(<RestrictedFunds />);
  fireEvent.click(screen.getByText("Assign spending"));
  expect(screen.getByText("synthetic-proposal-1")).toBeTruthy();
  expect(screen.getByText("Outside fund period")).toBeTruthy();
});

test("surfaces a negative unrestricted reserve from synthetic balances", () => {
  render(<RestrictedFunds />);
  fireEvent.change(
    screen.getByLabelText("Synthetic observed balance (Demo / USDC)"),
    { target: { value: "500" } },
  );
  expect(screen.getByText(/Negative unrestricted reserves/)).toBeTruthy();
  expect(screen.getByText("-500 USDC")).toBeTruthy();
});

test("separates dated restrictions from open-ended restrictions", () => {
  render(<RestrictedFunds />);
  expect(
    within(
      screen.getByRole("list", {
        name: "Restrictions sorted by remaining days",
      }),
    ).getByText("Training grants"),
  ).toBeTruthy();
  expect(
    within(
      screen.getByRole("list", { name: "Open-ended restrictions" }),
    ).getByText("Travel assistance"),
  ).toBeTruthy();
});

test("reviews documentation, exports a single fund and previews both sides", () => {
  render(<RestrictedFunds />);
  expect(screen.getByText(/Missing evidence/).textContent).toContain(
    "Attendance sheet",
  );
  fireEvent.change(screen.getByLabelText(/Required evidence/), {
    target: { value: "Receipt" },
  });
  expect(screen.queryByText(/Missing evidence/)).toBeNull();
  fireEvent.click(screen.getByText("Export sponsor CSV"));
  expect(downloadCsv).toHaveBeenCalledWith(
    "sponsor-statement.csv",
    expect.stringContaining(",0,1250,250,0,0,1000"),
  );
  fireEvent.change(screen.getByLabelText("Amount (USDC)"), {
    target: { value: "100" },
  });
  fireEvent.change(screen.getByLabelText("Reason"), {
    target: { value: "Transport" },
  });
  fireEvent.click(screen.getByText("Preview transfer"));
  expect(screen.getByText("900 USDC")).toBeTruthy();
  expect(screen.getByText("100 USDC")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Amount (USDC)"), {
    target: { value: "1001" },
  });
  fireEvent.click(screen.getByText("Preview transfer"));
  expect(screen.getByRole("alert").textContent).toContain("Insufficient");
  expect(screen.queryByText("900 USDC")).toBeNull();
});
