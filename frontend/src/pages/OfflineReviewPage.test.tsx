import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { OfflineReviewPage } from "./OfflineReviewPage";

// Synthetic fixture: made-up values, no live treasury.
const bundle = {
  version: 1,
  network: "testnet",
  treasury: "CTREASURY",
  ledger: "12345678901234567890",
  capturedAt: "2026-03-01T12:00:00.000Z",
  proposal: { id: "7", description: "<img src=x onerror=alert(1)>", status: "Pending", kind: "{}" },
  approvals: [{ approver: "GA", weight: "2" }],
};

function open(contents: string) {
  const file = new File([contents], "bundle.json", { type: "application/json" });
  fireEvent.change(screen.getByLabelText(/review bundle file/i), { target: { files: [file] } });
}

afterEach(() => vi.unstubAllGlobals());

describe("OfflineReviewPage (#1252)", () => {
  test("renders a local bundle with capture time, no RPC, disabled actions and no markup injection", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const { container } = render(<OfflineReviewPage />);
    open(JSON.stringify(bundle));

    const view = await screen.findByTestId("offline-bundle");
    expect(view).toHaveTextContent("captured 2026-03-01T12:00:00.000Z");
    expect(view).toHaveTextContent("ledger 12345678901234567890");
    expect(view).toHaveTextContent("<img src=x onerror=alert(1)>");
    expect(container.querySelector("img")).toBeNull();
    for (const name of ["Approve", "Execute", "Revoke"]) {
      expect(screen.getByRole("button", { name })).toBeDisabled();
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("edge case: a malformed or unsupported bundle shows an error and no contents", async () => {
    render(<OfflineReviewPage />);
    open(JSON.stringify({ ...bundle, version: 2 }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/Unsupported bundle version/));
    expect(screen.queryByTestId("offline-bundle")).toBeNull();

    open("{nope");
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/not valid JSON/));
  });
});
