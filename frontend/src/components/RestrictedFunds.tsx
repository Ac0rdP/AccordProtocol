import { useState } from "react";
import { downloadCsv } from "../lib/analytics";
import {
  allocateDeposit,
  assignProposalSpending,
  calculateUnrestrictedReserves,
  displayUnits,
  listExpiringFunds,
  parseFunds,
  previewTransfer,
  sponsorCsv,
  statement,
  timeline,
  type DepositReference,
  type ExecutedProposalPayment,
  type Fund,
} from "../lib/restrictedFunds";

const sample: Fund[] = [
  {
    id: "training",
    treasury: "Demo",
    token: "USDC",
    purpose: "Training grants",
    start: "2026-01-01",
    end: "2026-03-31",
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
  const [operationError, setOperationError] = useState("");
  const [revision, setRevision] = useState(0);
  const [selected, setSelected] = useState(sample[0].id);
  const [operationSequence, setOperationSequence] = useState(1);
  const [observedAmount, setObservedAmount] = useState("2000");
  const fund = funds.find((item) => item.id === selected)!;
  const targets = funds.filter(
    (item) =>
      item.id !== fund.id &&
      item.treasury === fund.treasury &&
      item.token === fund.token,
  );
  const asOf = new Date().toISOString().slice(0, 10);
  const validObservedAmount = /^\d+(\.\d{1,7})?$/.test(observedAmount);
  const reserves = validObservedAmount
    ? calculateUnrestrictedReserves(
        funds,
        [{ treasury: "Demo", token: "USDC", amount: observedAmount }],
        asOf,
      )
    : [];
  const expiries = listExpiringFunds(funds, asOf);

  const updateFunds = (next: Fund[]) => {
    setFunds(next);
    setJson(JSON.stringify(next, null, 2));
    setRevision((value) => value + 1);
  };

  return (
    <section className="my-6 space-y-4 rounded-xl border border-zinc-800 p-5 text-sm">
      <h3 className="font-semibold">Restricted funds</h3>
      <p className="text-zinc-400">
        {revision === 0 ? "Synthetic example. " : "Imported records. "}
        These off-chain records do not lock treasury assets. Changes stay in
        this tab until reload.
      </p>
      <div className="space-y-3 rounded-lg border border-zinc-800 p-4">
        <h4 className="font-semibold">Allocate synthetic deposit</h4>
        <p className="text-zinc-400">
          Split an imported deposit reference between funds in the same treasury
          and token.
        </p>
        {targets.length ? (
          <form
            className="flex flex-wrap items-end gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              const data = new FormData(event.currentTarget);
              const first = funds.find(
                (item) => item.id === String(data.get("firstFund")),
              )!;
              const deposit: DepositReference = {
                id: `synthetic-deposit-${operationSequence}`,
                treasury: first.treasury,
                token: first.token,
                date: String(data.get("date")),
                amount: String(data.get("depositAmount")),
                source: `https://example.org/deposits/${operationSequence}`,
              };
              try {
                updateFunds(
                  allocateDeposit(funds, deposit, [
                    {
                      fundId: first.id,
                      amount: String(data.get("firstAmount")),
                    },
                    {
                      fundId: String(data.get("secondFund")),
                      amount: String(data.get("secondAmount")),
                    },
                  ]),
                );
                setOperationSequence((value) => value + 1);
                setOperationError("");
              } catch (err) {
                setOperationError((err as Error).message);
              }
            }}
          >
            <label>
              Deposit amount ({fund.token})
              <input
                className={field}
                name="depositAmount"
                inputMode="decimal"
                defaultValue="300"
                required
              />
            </label>
            <label>
              First fund
              <select className={field} name="firstFund" defaultValue={fund.id}>
                <option value={fund.id}>{fund.purpose}</option>
              </select>
            </label>
            <label>
              First allocation ({fund.token})
              <input
                className={field}
                name="firstAmount"
                inputMode="decimal"
                defaultValue="100"
                required
              />
            </label>
            <label>
              Second fund
              <select
                className={field}
                name="secondFund"
                defaultValue={targets[0].id}
              >
                {targets.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.purpose}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Second allocation ({fund.token})
              <input
                className={field}
                name="secondAmount"
                inputMode="decimal"
                defaultValue="200"
                required
              />
            </label>
            <label>
              Deposit date
              <input
                className={field}
                name="date"
                type="date"
                defaultValue={asOf}
                required
              />
            </label>
            <button className={button}>Allocate deposit</button>
          </form>
        ) : (
          <p>No other fund uses this treasury and token.</p>
        )}
      </div>
      <div className="space-y-3 rounded-lg border border-zinc-800 p-4">
        <h4 className="font-semibold">Unrestricted reserves</h4>
        <p className="text-zinc-400">
          Synthetic observed balances are reduced by unspent fund allocations.
        </p>
        <label>
          Observed balance (Demo / USDC)
          <input
            aria-label="Synthetic observed balance (Demo / USDC)"
            className={field}
            inputMode="decimal"
            value={observedAmount}
            onChange={(event) => setObservedAmount(event.target.value)}
          />
        </label>
        {!validObservedAmount && (
          <p role="alert">Enter a non-negative amount with up to seven decimals.</p>
        )}
        <dl aria-live="polite" className="grid gap-3 sm:grid-cols-2">
          {reserves.map((reserve) => {
            const label =
              reserve.status === "missing-balance"
                ? "Missing observed balance"
                : reserve.status === "negative"
                  ? "Negative unrestricted reserves"
                  : "Unrestricted reserves";
            return (
              <div key={`${reserve.treasury}-${reserve.token}`}>
                <dt className="text-zinc-400">
                  {reserve.treasury} · {reserve.token} · {label}
                </dt>
                <dd className={numeric + " break-all"}>
                  {reserve.unrestricted === null
                    ? "—"
                    : `${displayUnits(reserve.unrestricted)} ${reserve.token}`}
                </dd>
                <dd className="text-xs text-zinc-500">
                  Restricted: {displayUnits(reserve.restricted)} {reserve.token}
                </dd>
              </div>
            );
          })}
        </dl>
      </div>
      <div className="space-y-3 rounded-lg border border-zinc-800 p-4">
        <h4 className="font-semibold">Restriction expirations</h4>
        <h5 className="text-zinc-400">Dated restrictions</h5>
        {expiries.expiring.length ? (
          <ol aria-label="Restrictions sorted by remaining days">
            {expiries.expiring.map(({ fund: item, remainingDays }) => (
              <li key={item.id} className="flex flex-wrap gap-2 py-1">
                <span>{item.purpose}</span>
                <span className="text-zinc-400">
                  Ends {item.end} · {remainingDays} days remaining
                </span>
              </li>
            ))}
          </ol>
        ) : (
          <p>No dated restrictions.</p>
        )}
        <h5 className="text-zinc-400">Open-ended restrictions</h5>
        {expiries.openEnded.length ? (
          <ul aria-label="Open-ended restrictions">
            {expiries.openEnded.map((item) => (
              <li key={item.id}>{item.purpose}</li>
            ))}
          </ul>
        ) : (
          <p>None.</p>
        )}
      </div>
      {operationError && <p role="alert">{operationError}</p>}
      <div className="space-y-3 rounded-lg border border-zinc-800 p-4">
        <h4 className="font-semibold">Assign executed proposal spending</h4>
        <p className="text-zinc-400">
          Executed payments are attached to the selected fund. Payments outside
          its restriction period stay visible and are flagged.
        </p>
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            const proposal: ExecutedProposalPayment = {
              proposalId: `synthetic-proposal-${operationSequence}`,
              status: "executed",
              treasury: fund.treasury,
              token: fund.token,
              date: String(data.get("proposalDate")),
              amount: String(data.get("proposalAmount")),
              source: `https://example.org/proposals/${operationSequence}`,
              evidence: {},
            };
            try {
              const nextFund = assignProposalSpending(fund, proposal);
              updateFunds(
                funds.map((item) =>
                  item.id === nextFund.id ? nextFund : item,
                ),
              );
              setOperationSequence((value) => value + 1);
              setOperationError("");
            } catch (err) {
              setOperationError((err as Error).message);
            }
          }}
        >
          <label>
            Fund
            <select
              className={field}
              value={fund.id}
              onChange={(event) => setSelected(event.target.value)}
            >
              {funds.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.purpose} ({item.token})
                </option>
              ))}
            </select>
          </label>
          <label>
            Proposal payment ({fund.token})
            <input
              className={field}
              name="proposalAmount"
              inputMode="decimal"
              defaultValue="50"
              required
            />
          </label>
          <label>
            Execution date
            <input
              className={field}
              name="proposalDate"
              type="date"
              defaultValue={asOf}
              required
            />
          </label>
          <button className={button}>Assign spending</button>
        </form>
      </div>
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
              updateFunds(next);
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
