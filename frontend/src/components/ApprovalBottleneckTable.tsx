import type { BottleneckRow } from "../lib/approvalBottlenecks";

const fmt = (secs: number | null) => (secs === null ? "Unavailable" : `${secs}s`);

/** Accessible table of approval wait times per stage (#1238). */
export function ApprovalBottleneckTable({ rows }: { rows: BottleneckRow[] }) {
  return (
    <table aria-label="Approval bottlenecks by stage">
      <caption>Time proposals wait in each approval stage</caption>
      <thead>
        <tr>
          <th scope="col">Stage</th>
          <th scope="col">Samples</th>
          <th scope="col">Median wait</th>
          <th scope="col">Longest wait</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.stage}>
            <th scope="row">{row.stage}</th>
            <td>{row.samples}</td>
            <td>{fmt(row.medianSecs)}</td>
            <td>{fmt(row.maxSecs)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
