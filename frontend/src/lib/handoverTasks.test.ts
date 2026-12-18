import { describe, expect, it } from "vitest";
import {
  assignHandoverTask,
  isHandoverTaskOverdue,
  type HandoverChecklist,
} from "./workflows";

function makeChecklist(): HandoverChecklist {
  return {
    treasuryId: "treasury-1",
    departingAddress: "GDEPARTING",
    targetDate: "2026-12-31",
    tasks: [{ id: "t1", label: "Reassign webhooks", done: false }],
  };
}

describe("handover task assignment (#1244)", () => {
  it("attaches an owner and due date to a task", () => {
    const { checklist, warning } = assignHandoverTask(makeChecklist(), "t1", {
      ownerAddress: "GSUCCESSOR",
      dueDate: "2026-12-01",
    });
    expect(checklist.tasks[0]).toMatchObject({ ownerAddress: "GSUCCESSOR", dueDate: "2026-12-01" });
    expect(warning).toBeUndefined();
  });

  it("flags an assignment to the departing owner", () => {
    const { warning } = assignHandoverTask(makeChecklist(), "t1", {
      ownerAddress: "GDEPARTING",
      dueDate: "2026-12-01",
    });
    expect(warning).toMatch(/departing owner/i);
  });

  it("flags an overdue unfinished task", () => {
    const task = { id: "t1", label: "x", done: false, dueDate: "2020-01-01" };
    expect(isHandoverTaskOverdue(task, new Date("2026-01-01"))).toBe(true);
  });

  it("does not flag a finished task as overdue", () => {
    const task = { id: "t1", label: "x", done: true, dueDate: "2020-01-01" };
    expect(isHandoverTaskOverdue(task, new Date("2026-01-01"))).toBe(false);
  });
});
