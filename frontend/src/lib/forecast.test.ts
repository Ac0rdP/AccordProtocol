import { describe, expect, it } from "vitest";
import type { RecurringSchedule } from "../types/accord";
import {
  createForecastScenario,
  updateScenarioSchedule,
} from "./forecast";

const baseSchedules: RecurringSchedule[] = [
  {
    id: "sch-1",
    recipient: "GRECIPIENT",
    amount: "500",
    interval: 2592000,
    status: "active",
  } as RecurringSchedule,
];

describe("forecast scenarios", () => {
  it("clones inputs so editing a scenario leaves original schedules unchanged", () => {
    const scenario = createForecastScenario("Q3 Growth", baseSchedules, 1000);
    const updated = updateScenarioSchedule(scenario, "sch-1", { amount: "900" });

    expect(updated.schedules[0].amount).toBe("900");
    expect(scenario.schedules[0].amount).toBe("500");
    expect(baseSchedules[0].amount).toBe("500");
  });
});
