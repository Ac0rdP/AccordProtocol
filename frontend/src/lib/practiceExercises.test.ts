import { describe, expect, it } from "vitest";
import { BROKEN_EXERCISE_EXAMPLE, PRACTICE_EXERCISES, validateExercise } from "./practiceExercises";

describe("contributor-authored exercise validation (#1268)", () => {
  it("accepts every real, contributor-facing exercise", () => {
    for (const exercise of PRACTICE_EXERCISES) {
      const result = validateExercise(exercise);
      expect(result.ok, `${exercise.id}: ${JSON.stringify(result.issues)}`).toBe(true);
      expect(result.issues).toEqual([]);
    }
  });

  it("rejects the deliberately broken example for an invalid reference, naming the offending step", () => {
    const result = validateExercise(BROKEN_EXERCISE_EXAMPLE);
    expect(result.ok).toBe(false);
    expect(result.issues).toEqual([
      {
        code: "INVALID_REFERENCE",
        step: 1,
        address: "GPRACTICEOWNERC00000000000000000000000000000000000003",
      },
    ]);
  });

  it("flags a missing owners list", () => {
    const result = validateExercise({
      id: "no-owners",
      title: "x",
      owners: [],
      threshold: 1,
      steps: [],
      expectedOutcome: () => true,
      expectedOutcomeDescription: "",
    });
    expect(result.ok).toBe(false);
    expect(result.issues).toEqual([{ code: "MISSING_OWNERS" }]);
  });

  it("flags a threshold outside the owners' total weight", () => {
    const owners = [{ address: "GOWNER1", weight: 1 }];
    const result = validateExercise({
      id: "bad-threshold",
      title: "x",
      owners,
      threshold: 5,
      steps: [],
      expectedOutcome: () => true,
      expectedOutcomeDescription: "",
    });
    expect(result.ok).toBe(false);
    expect(result.issues).toEqual([{ code: "INVALID_THRESHOLD" }]);
  });

  it("flags an unreachable expected outcome even when every step runs cleanly", () => {
    const owners = [
      { address: "GOWNER1", weight: 1 },
      { address: "GOWNER2", weight: 1 },
    ];
    const result = validateExercise({
      id: "unreachable-outcome",
      title: "x",
      owners,
      threshold: 2,
      steps: [{ action: "propose", address: "GOWNER1", description: "x" }],
      // A single-approval-free proposal is never "Executed".
      expectedOutcome: (state) => state.proposals[0]?.status === "Executed",
      expectedOutcomeDescription: "",
    });
    expect(result.ok).toBe(false);
    expect(result.issues).toEqual([{ code: "UNREACHABLE_OUTCOME" }]);
  });

  it("flags a step that fails when actually run, naming the step and the error", () => {
    const owners = [{ address: "GOWNER1", weight: 1 }];
    const result = validateExercise({
      id: "step-fails",
      title: "x",
      owners,
      threshold: 1,
      // approve before any proposal exists.
      steps: [{ action: "approve", address: "GOWNER1", proposalId: 1 }],
      expectedOutcome: () => true,
      expectedOutcomeDescription: "",
    });
    expect(result.ok).toBe(false);
    expect(result.issues).toEqual([
      { code: "STEP_FAILED", step: 0, message: "Practice proposal 1 not found." },
    ]);
  });
});
