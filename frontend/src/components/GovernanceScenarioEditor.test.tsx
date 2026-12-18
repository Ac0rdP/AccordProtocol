import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { GovernanceScenarioEditor } from "./GovernanceScenarioEditor";

const members = [
  { address: "alice", weight: 5, roles: ["Owner"] },
  { address: "bob", weight: 3, roles: ["Approver"] },
  { address: "cara", weight: 2, roles: ["Owner"] },
];

describe("GovernanceScenarioEditor", () => {
  it("offers equal-weight and single-owner absence examples without a signature", () => {
    render(<GovernanceScenarioEditor members={members} threshold={6} />);

    expect(screen.getByText(/No signature requested/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Equal weights" }));
    expect(screen.getAllByText(/voting weight 1/).length).toBe(3);

    const diff = screen.getByTestId("governance-settings-diff").textContent ?? "";
    expect(diff).toContain("Threshold 6 → 6");
    expect(diff).toContain("5 → 1");

    fireEvent.click(screen.getByRole("button", { name: "Reset scenario" }));
    expect(screen.queryByTestId("governance-settings-diff")).toBeNull();
    expect(screen.getByText(/voting weight 5/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Single-owner absence" }));
    expect(screen.getByText(/alice/)).toBeTruthy();
    expect(screen.getByText(/absent in this scenario/)).toBeTruthy();
    expect(screen.getByText(/voting weight 5/)).toBeTruthy();
  });

  it("exports a hypothetical brief and explains a conflicting threshold", () => {
    render(<GovernanceScenarioEditor members={members} threshold={6} />);

    expect(screen.getByTestId("threshold-recommendation").textContent).toMatch(
      /No threshold satisfies both/,
    );

    fireEvent.click(screen.getByRole("button", { name: "Export comparison brief" }));
    const brief = screen.getByTestId("governance-brief").textContent ?? "";
    expect(brief).toMatch(/Hypothetical/);
    expect(brief).toMatch(/Snapshot time: /);
    expect(brief).not.toMatch(/availability/);
  });
});
