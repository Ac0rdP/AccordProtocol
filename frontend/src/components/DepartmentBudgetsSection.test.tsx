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

  test("creates, renames, and archives cost centers while preserving earlier assignments", () => {
    render(<DepartmentBudgetsSection />);

    // Rename Engineering (Primary Treasury) -> Core Protocol
    fireEvent.click(
      screen.getByRole("button", {
        name: /rename engineering \(primary treasury\)/i,
      }),
    );
    fireEvent.change(
      screen.getByLabelText("Edit name for cc-primary-engineering"),
      {
        target: { value: "Core Protocol" },
      },
    );
    fireEvent.click(screen.getByRole("button", { name: /^save$/i }));

    expect(screen.getByRole("status")).toHaveTextContent(
      /Renamed center cc-primary-engineering to "Core Protocol" with earlier assignments preserved/i,
    );
    // Earlier Q1 & Q2 budgets and spent amounts stay preserved under the new name
    expect(screen.getByText("18,500.00 USDC")).toBeInTheDocument();
    expect(screen.getByText("25,000.00 USDC")).toBeInTheDocument();

    // Archive Grants and verify archived centers can be inspected and restored
    fireEvent.click(
      screen.getByRole("button", {
        name: /archive grants \(primary treasury\)/i,
      }),
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      /Archived "Grants" \(cc-primary-grants\)/i,
    );
    // Existing Grants budget stays auditable in the table
    expect(screen.getByText("Over Budget (108.0%)")).toBeInTheDocument();

    // Show archived centers reveals Legacy Events and Grants, and allows restoring Grants
    fireEvent.click(screen.getByLabelText(/show archived centers/i));
    expect(screen.getByText("Legacy Events")).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", {
        name: /restore grants \(primary treasury\)/i,
      }),
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      /Restored "Grants" \(cc-primary-grants\)/i,
    );

    // Creating a duplicate cost center name is rejected
    fireEvent.change(screen.getByLabelText("New Center Name"), {
      target: { value: "Core Protocol" },
    });
    fireEvent.click(screen.getByRole("button", { name: /add cost center/i }));
    expect(screen.getByRole("alert")).toHaveTextContent(/already exists/i);
  });
});
