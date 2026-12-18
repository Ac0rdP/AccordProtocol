import { useState } from "react";
import { downloadCsv } from "../lib/analytics";
import {
  displayUnits,
  parseFunds,
  previewTransfer,
  sponsorCsv,
  statement,
  timeline,
  type Fund,
} from "../lib/restrictedFunds";

const sample: Fund[] = [
  {
    id: "training",
    treasury: "Demo",
    token: "USDC",
    purpose: "Training grants",
    start: "2026-01-01",
    conditions: ["Receipt", "Attendance sheet"],
    activity: [
      {
        id: "deposit-1",
        kind: "allocation",
        date: "2026-01-01",
        amount: "1250",
        source: "https://example.org/deposits/1",
      },
      {
        id: "proposal-2",
        kind: "payment",
        date: "2026-02-10",
        amount: "250",
        source: "https://example.org/proposals/2",
        evidence: { Receipt: "R-123" },
      },
    ],
  },
  {
    id: "travel",
    treasury: "Demo",
    token: "USDC",
    purpose: "Travel assistance",
    start: "2026-01-01",
    conditions: [],
    activity: [],
  },
];

const field =
  "block w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-white focus-visible:ring-2 focus-visible:ring-emerald-400";
const button =
  "rounded-lg bg-emerald-700 px-3 py-2 text-sm text-white hover:bg-emerald-600 focus-visible:ring-2 focus-visible:ring-white";
const numeric = "font-mono tabular-nums";

export function RestrictedFunds() {
  const [funds, setFunds] = useState(sample);
  const [json, setJson] = useState(JSON.stringify(sample, null, 2));
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [selected, setSelected] = useState(sample[0].id);
  const fund = funds.find((item) => item.id === selected)!;
  return (
    <section className="my-6 space-y-4 rounded-xl border border-zinc-800 p-5 text-sm">
      <h3 className="font-semibold">Restricted funds</h3>
      <p className="text-zinc-400">
        {revision === 0 ? "Synthetic example. " : "Imported records. "}
        These off-chain records do not lock treasury assets. Changes stay in
        this tab until reload.
      </p>
      <details>
        <summary className="cursor-pointer text-emerald-400">
          Edit funds and evidence requirements
        </summary>
        <p className="my-2">
          Each activity inherits its fund’s treasury and token. List required
          documents in conditions and match each description to a payment
          evidence reference.
        </p>
        <textarea
          aria-label="Fund records JSON"
          rows={10}
          className={field + " font-mono"}
          value={json}
          onChange={(event) => setJson(event.target.value)}
        />
        <button
          className={button + " mt-2"}
          onClick={() => {
            try {
              const next = parseFunds(json);
              setSelected(next[0].id);
              setFunds(next);
              setRevision((value) => value + 1);
              setError("");
            } catch {
              setError(
                "Check the JSON, unique IDs, dates, positive amounts, evidence and HTTPS source links.",
              );
            }
          }}
        >
          Load records
        </button>
        {error && <p role="alert">{error}</p>}
      </details>
      <label className="block">
        Fund
        <select
          className={field}
          value={selected}
          onChange={(event) => setSelected(event.target.value)}
        >
          {funds.map((item) => (
            <option key={item.id} value={item.id}>
              {item.treasury} · {item.purpose} ({item.token})
            </option>
          ))}
        </select>
      </label>
      <label className="block">
        Required evidence (one description per line)
        <textarea
          className={field}
          rows={2}
          value={fund.conditions.join("\n")}
          onChange={(event) => {
            const conditions = event.target.value.split("\n");
            const next = funds.map((item) =>
              item.id === selected ? { ...item, conditions } : item,
            );
            setFunds(next);
            setJson(JSON.stringify(next, null, 2));
          }}
        />
      </label>
      <FundReview
        key={revision + "-" + selected}
        fund={{
          ...fund,
          conditions: [
            ...new Set(fund.conditions.map((c) => c.trim()).filter(Boolean)),
          ],
        }}
        funds={funds}
      />
    </section>
  );
}

function FundReview({ fund, funds }: { fund: Fund; funds: Fund[] }) {
  const [start, setStart] = useState(fund.start);
  const [end, setEnd] = useState(
    fund.end ?? timeline(fund).at(-1)?.date ?? fund.start,
  );
  const [preview, setPreview] = useState<readonly Fund[]>([]);
  const [error, setError] = useState("");
  const targets = funds.filter(
    (item) =>
      item.id !== fund.id &&
      item.treasury === fund.treasury &&
      item.token === fund.token,
  );
  const totals =
    start.length === 10 && end.length === 10 && start <= end
      ? statement(fund, start, end)
      : null;
  return (
    <>
      <h4 className="font-semibold">Sponsor statement</h4>
      <div className="flex flex-wrap items-end gap-3">
        <label>
          From
          <input
            className={field}
            type="date"
            value={start}
            onChange={(e) => setStart(e.target.value)}
          />
        </label>
        <label>
          Through
          <input
            className={field}
            type="date"
            value={end}
            onChange={(e) => setEnd(e.target.value)}
          />
        </label>
        <button
          disabled={!totals}
          className={button + " disabled:opacity-50"}
          onClick={() =>
            downloadCsv("sponsor-statement.csv", sponsorCsv(fund, start, end))
          }
        >
          Export sponsor CSV
        </button>
      </div>
      {totals ? (
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {Object.entries({
            Opening: totals.opening,
            Additions: totals.additions,
            Spending: totals.spending,
            Closing: totals.closing,
          }).map(([label, amount]) => (
            <div key={label}>
              <dt className="text-zinc-400">{label}</dt>
              <dd className={numeric + " break-all"}>
                {displayUnits(amount)} {fund.token}
              </dd>
            </div>
          ))}
        </dl>
      ) : (
        <p role="alert">Select a valid date range.</p>
      )}
      <h4 className="font-semibold">All fund activity</h4>
      <p>Required evidence · {fund.conditions.join(", ") || "None"}</p>
      {!fund.activity.length && <p>No recorded activity.</p>}
      <ol className="divide-y divide-zinc-800">
        {timeline(fund).map((row) => (
          <li key={row.id} className="flex flex-wrap gap-3 py-2">
            <time className={numeric}>{row.date}</time>
            {row.kind}
            {"source" in row && (
              <a
                href={row.source}
                rel="noreferrer"
                target="_blank"
                className="text-emerald-400 underline"
              >
                {row.id}
              </a>
            )}
            <span className={numeric + " ml-auto"}>
              {row.amount} {fund.token}
            </span>
            {row.outsidePeriod && (
              <span className="text-amber-300">Outside fund period</span>
            )}
            {row.missing.length > 0 && (
              <span className="w-full text-amber-300">
                Missing evidence · {row.missing.join(", ")}
              </span>
            )}
          </li>
        ))}
      </ol>
      <h4 className="font-semibold">Transfer preview</h4>
      {!targets.length ? (
        <p>No other fund uses this treasury and token.</p>
      ) : (
        <form
          className="flex flex-wrap items-end gap-3"
          onChange={() => {
            setPreview([]);
            setError("");
          }}
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            const to = targets.find((item) => item.id === data.get("target"))!;
            try {
              setPreview(
                previewTransfer(
                  fund,
                  to,
                  String(data.get("amount")),
                  String(data.get("date")),
                  String(data.get("reason")),
                ),
              );
              setError("");
            } catch (err) {
              setPreview([]);
              setError((err as Error).message);
            }
          }}
        >
          <label>
            Destination
            <select name="target" className={field}>
              {targets.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.purpose}
                </option>
              ))}
            </select>
          </label>
          <label>
            Transfer date
            <input
              className={field}
              name="date"
              type="date"
              defaultValue={end}
              required
            />
          </label>
          <label>
            Amount ({fund.token})
            <input
              className={field}
              name="amount"
              inputMode="decimal"
              required
            />
          </label>
          <label>
            Reason
            <input className={field} name="reason" required />
          </label>
          <button className={button}>Preview transfer</button>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      <div aria-live="polite">
        {preview.map((item) => {
          const row = item.activity.at(-1)!;
          if (!("reason" in row)) return null;
          return (
            <p key={item.id}>
              {item.purpose} · {row.kind} {row.amount} · {row.reason} · Balance
              on {row.date}{" "}
              <span className={numeric}>
                {displayUnits(statement(item, row.date, row.date).closing)}{" "}
                {item.token}
              </span>
            </p>
          );
        })}
      </div>
    </>
  );
}
