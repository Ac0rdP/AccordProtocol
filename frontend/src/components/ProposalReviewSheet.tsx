import type { Proposal } from "../types/accord";

type ProposalReviewSheetProps = {
  proposal: Proposal;
  /** Ledger the data was read at. Shown as "unknown" when not available. */
  ledger: number | null;
  /** When the sheet was produced. */
  capturedAt: Date;
  /** Contract the proposal belongs to, if known. */
  contractId?: string;
};

/**
 * Printable, read-only review sheet for one proposal (#1254).
 *
 * Shows full addresses, the raw on-chain amount and the ledger number, and
 * wraps long values instead of clipping them. It is labelled as a historical
 * snapshot: what it shows may already differ from live state. It renders no
 * buttons and starts no wallet action.
 */
export function ProposalReviewSheet({ proposal, ledger, capturedAt, contractId }: ProposalReviewSheetProps) {
  const rows: Array<[string, string]> = [
    ["Proposal", `#${proposal.id}`],
    ["Status at snapshot", proposal.status],
    ["Kind", proposal.kind],
    ["Proposer", proposal.proposer],
    ["Recipient", proposal.recipientAddress ?? proposal.to],
    ["Token", proposal.tokenAddress ?? proposal.token],
    ["Raw amount (stroops)", proposal.rawAmount ?? "not recorded"],
    ["Display amount", `${proposal.amount} ${proposal.token}`],
    ["Approvals", `${proposal.approvals} of ${proposal.threshold}`],
    ["Deadline", proposal.deadline],
    ["Attachment SHA-256", proposal.attachmentHash ?? "none"],
  ];
  if (contractId) rows.unshift(["Contract", contractId]);

  return (
    <article
      aria-label={`Review sheet for proposal #${proposal.id}`}
      data-testid="proposal-review-sheet"
      className="proposal-review-sheet text-black"
    >
      <header>
        <p className="text-xs font-semibold uppercase tracking-widest">Historical snapshot</p>
        <h2 className="text-xl font-semibold">Proposal #{proposal.id} review sheet</h2>
        <p className="text-sm">
          Ledger {ledger ?? "unknown"} · captured {capturedAt.toISOString()}. This sheet records the
          proposal as read at that ledger. Check live state before acting on it.
        </p>
      </header>
      <dl className="mt-4">
        {rows.map(([label, value]) => (
          <div key={label} className="border-b border-zinc-300 py-1">
            <dt className="text-xs uppercase">{label}</dt>
            {/* break-all + pre-wrap: long addresses and amounts wrap, never clip. */}
            <dd className="font-mono text-sm [overflow-wrap:anywhere] break-all whitespace-pre-wrap">{value}</dd>
          </div>
        ))}
      </dl>
      <section className="mt-4">
        <h3 className="text-sm font-semibold">Approvers at snapshot</h3>
        {proposal.approverAddresses.length === 0 ? (
          <p className="text-sm">None recorded.</p>
        ) : (
          <ul>
            {proposal.approverAddresses.map((address) => (
              <li key={address} className="font-mono text-sm break-all">
                {address}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="mt-4">
        <h3 className="text-sm font-semibold">Description</h3>
        <p className="text-sm whitespace-pre-wrap break-words">{proposal.description}</p>
      </section>
    </article>
  );
}
