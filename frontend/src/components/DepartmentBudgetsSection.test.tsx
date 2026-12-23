import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { DepartmentBudgetsSection } from "./DepartmentBudgetsSection";

describe("DepartmentBudgetsSection", () => {
  test("renders synthetic fixtures for treasuries, cost centers, and spending status", () => {
    render(<DepartmentBudgetsSection />);

    expect(screen.getByText("Department Period Budgets")).toBeInTheDocument();
    expect(screen.getByText("Synthetic Fixtures")).toBeInTheDocument();
    expect(screen.getByText("25,000.00 USDC")).toBeInTheDocument();
    expect(screen.getByText("18,500.00 USDC")).toBeInTheDocument();
    expect(screen.getByText("Over Budget (108.0%)")).toBeInTheDocument();
  });

  test("allows adding an adjacent period and rejects overlapping periods for the same pair", () => {
    render(<DepartmentBudgetsSection />);

    // Default form values target Primary Treasury / Engineering / USDC / 2026-07-01..2026-09-30 (adjacent to Q2 fixture 2026-04-01..2026-06-30)
    fireEvent.click(screen.getByRole("button", { name: /add period budget/i }));

    expect(screen.getByRole("status")).toHaveTextContent(
      /Saved off-chain budget for Engineering \(USDC\) from 2026-07-01 to 2026-09-30/i,
    );
    expect(screen.getAllByText("28,000.00 USDC")).toHaveLength(2);

    // Now try an overlapping period (2026-06-15..2026-07-15 overlaps Q2 and Q3)
    fireEvent.change(screen.getByLabelText("Period Start"), {
      target: { value: "2026-06-15" },
    });
    fireEvent.change(screen.getByLabelText("Period End"), {
      target: { value: "2026-07-15" },
    });
    fireEvent.click(screen.getByRole("button", { name: /add period budget/i }));

    expect(screen.getByRole("alert")).toHaveTextContent(/overlaps/i);
  });

  test("filters budgets by treasury and token", () => {
    render(<DepartmentBudgetsSection />);

    fireEvent.change(screen.getByLabelText("Filter Treasury"), {
      target: { value: "R&D Treasury" },
    });

    expect(screen.getByText("40,000.00 XLM")).toBeInTheDocument();
    expect(screen.queryByText("25,000.00 USDC")).not.toBeInTheDocument();
  });
});
