import { useMemo, useState } from "react";
import {
  GOVERNANCE_PRESETS,
  applyGovernancePreset,
  captureGovernanceSnapshot,
  createGovernanceScenario,
  exportGovernanceComparisonBrief,
  formatGovernanceComparisonBrief,
  governanceSettingsTable,
  recommendFeasibleThresholds,
  type GovernanceScenario,
  type ScenarioMember,
} from "../lib/governanceHealth";

type GovernanceScenarioEditorProps = {
  members: ScenarioMember[];
  threshold: number;
};

/**
 * Read-only what-if editor. Presets copy the current owners and never ask
 * for a wallet signature.
 */
export function GovernanceScenarioEditor({ members, threshold }: GovernanceScenarioEditorProps) {
  const [capturedAt] = useState(() => new Date().toISOString());
  const memberKey = JSON.stringify(members);
  const snapshot = useMemo(
    () => captureGovernanceSnapshot(JSON.parse(memberKey) as ScenarioMember[], threshold, capturedAt),
    [memberKey, threshold, capturedAt],
  );
  const snapshotKey = JSON.stringify(snapshot);
  const [override, setOverride] = useState<{ key: string; scenario: GovernanceScenario } | null>(
    null,
  );
  const scenario =
    override && override.key === snapshotKey
      ? override.scenario
      : createGovernanceScenario(snapshot);
  const [minSignerCount, setMinSignerCount] = useState(2);
  const [absenceTolerance, setAbsenceTolerance] = useState(1);
  const [briefText, setBriefText] = useState<string | null>(null);

  const recommendation = recommendFeasibleThresholds(scenario, minSignerCount, absenceTolerance);
  const settings = governanceSettingsTable(scenario);
  const settingsChanges = settings.rows.filter((row) => row.status !== "unchanged");
  const thresholdChanged = settings.threshold.before !== settings.threshold.after;

  function apply(preset: (typeof GOVERNANCE_PRESETS)[keyof typeof GOVERNANCE_PRESETS]) {
    setOverride({
      key: snapshotKey,
      scenario: applyGovernancePreset(createGovernanceScenario(snapshot), preset),
    });
    setBriefText(null);
  }

  function reset() {
    setOverride(null);
    setBriefText(null);
  }

  function exportBrief() {
    const brief = exportGovernanceComparisonBrief(scenario);
    setBriefText(formatGovernanceComparisonBrief(brief));
  }

  return (
    <section
      aria-label="Governance scenario"
      className="mb-8 rounded-xl border border-zinc-800 bg-zinc-900 p-5"
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-medium text-zinc-300">Governance scenario</h2>
        <p className="text-xs text-zinc-500">Read-only. No signature requested.</p>
      </div>

      <div className="mb-4 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => apply(GOVERNANCE_PRESETS.equalWeights)}
          className="rounded-lg bg-zinc-800 px-3 py-1.5 text-sm text-zinc-200 hover:bg-zinc-700"
        >
          Equal weights
        </button>
        <button
          type="button"
          onClick={() => apply(GOVERNANCE_PRESETS.singleOwnerAbsence)}
          className="rounded-lg bg-zinc-800 px-3 py-1.5 text-sm text-zinc-200 hover:bg-zinc-700"
        >
          Single-owner absence
        </button>
        <button
          type="button"
          onClick={reset}
          className="rounded-lg border border-zinc-700 px-3 py-1.5 text-sm text-zinc-400 hover:text-zinc-200"
        >
          Reset scenario
        </button>
      </div>

      <ul className="mb-4 space-y-1 text-xs text-zinc-400">
        {scenario.members.map((member) => (
          <li key={member.address}>
            <span className="font-mono text-zinc-300">{member.address}</span>
            {" · voting weight "}
            {member.weight}
            {scenario.absent.includes(member.address) ? " · absent in this scenario" : ""}
          </li>
        ))}
      </ul>

      {(settingsChanges.length > 0 || thresholdChanged) && (
        <table
          data-testid="governance-settings-diff"
          className="mb-4 w-full text-left text-xs text-zinc-400"
        >
          <caption className="mb-1 text-left text-zinc-500">
            {`Threshold ${settings.threshold.before} → ${settings.threshold.after}`}
          </caption>
          <thead>
            <tr>
              <th scope="col">Owner</th>
              <th scope="col">Change</th>
              <th scope="col">Weight</th>
              <th scope="col">Roles</th>
            </tr>
          </thead>
          <tbody>
            {settingsChanges.map((row) => (
              <tr key={row.address}>
                <td className="font-mono text-zinc-300">{row.address}</td>
                <td>{row.status === "added" ? "Newly added" : row.status === "removed" ? "Removed" : "Changed"}</td>
                <td>{`${row.beforeWeight ?? "—"} → ${row.afterWeight ?? "—"}`}</td>
                <td>{`${row.beforeRoles?.join(", ") || "—"} → ${row.afterRoles?.join(", ") || "—"}`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <div className="mb-3 flex flex-wrap gap-4 text-sm">
        <label className="flex items-center gap-2 text-zinc-400">
          Minimum signers
          <input
            aria-label="Minimum signers"
            type="number"
            min={1}
            value={minSignerCount}
            onChange={(event) => setMinSignerCount(Number(event.target.value))}
            className="w-16 rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1 text-zinc-200"
          />
        </label>
        <label className="flex items-center gap-2 text-zinc-400">
          Absence tolerance
          <input
            aria-label="Absence tolerance"
            type="number"
            min={0}
            value={absenceTolerance}
            onChange={(event) => setAbsenceTolerance(Number(event.target.value))}
            className="w-16 rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1 text-zinc-200"
          />
        </label>
      </div>

      <p className="mb-4 text-sm text-zinc-300" data-testid="threshold-recommendation">
        {recommendation.conflict
          ? recommendation.conflict
          : `Thresholds ${recommendation.min}–${recommendation.max} satisfy both constraints.`}
      </p>

      <button
        type="button"
        onClick={exportBrief}
        className="rounded-lg bg-zinc-800 px-3 py-1.5 text-sm text-zinc-200 hover:bg-zinc-700"
      >
        Export comparison brief
      </button>
      {briefText && (
        <pre
          data-testid="governance-brief"
          className="mt-3 whitespace-pre-wrap rounded-lg border border-zinc-800 bg-zinc-950 p-3 text-xs text-zinc-300"
        >
          {briefText}
        </pre>
      )}
    </section>
  );
}
