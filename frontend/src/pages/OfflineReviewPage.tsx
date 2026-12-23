import { useState } from "react";
import { MAX_OFFLINE_BUNDLE_BYTES, parseOfflineBundle, type OfflineBundle } from "../lib/offlineBundle";

function readText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Could not read the bundle file."));
    reader.readAsText(file);
  });
}

const ACTIONS = ["Approve", "Execute", "Revoke"] as const;

/**
 * Opens a proposal review bundle from a local file (#1252). It makes no RPC or
 * wallet calls: the file is read in the browser, parsed as untrusted data and
 * shown as text. Transaction actions are shown disabled.
 */
export function OfflineReviewPage() {
  const [bundle, setBundle] = useState<OfflineBundle | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function onFile(file: File | undefined) {
    setBundle(null);
    setError(null);
    if (!file) return;
    if (file.size > MAX_OFFLINE_BUNDLE_BYTES) {
      setError("Bundle is too large to open.");
      return;
    }
    try {
      setBundle(parseOfflineBundle(await readText(file)));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read the bundle.");
    }
  }

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold text-white">Offline proposal review</h1>
        <p className="mt-1 text-sm text-zinc-400">
          Open a review bundle from your computer. Nothing is sent anywhere and no wallet is used.
        </p>
      </header>

      <label className="block text-sm text-zinc-300">
        Review bundle file
        <input
          type="file"
          accept="application/json,.json"
          onChange={(e) => void onFile(e.target.files?.[0])}
          className="mt-1 block text-sm text-zinc-400"
        />
      </label>

      {error && (
        <p role="alert" className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-300">
          {error}
        </p>
      )}

      {bundle && (
        <section aria-label="Bundle contents" data-testid="offline-bundle" className="space-y-4">
          <p className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-200">
            Historical snapshot captured {bundle.capturedAt ?? "at an unknown time"} at ledger {bundle.ledger}. It may
            differ from live state, so check live state before acting on it.
          </p>
          <dl className="grid gap-2 text-sm">
            {[
              ["Network", bundle.network],
              ["Treasury", bundle.treasury],
              ...Object.entries(bundle.proposal).map(([k, v]) => [`Proposal ${k}`, v === null ? "none" : String(v)]),
            ].map(([label, value]) => (
              <div key={label} className="border-b border-zinc-800 py-1">
                <dt className="text-xs uppercase text-zinc-500">{label}</dt>
                {/* Rendered as text: bundle values are never interpreted as markup. */}
                <dd className="break-all font-mono text-zinc-200">{value}</dd>
              </div>
            ))}
          </dl>
          <div>
            <h2 className="text-sm font-semibold text-zinc-200">Approvals</h2>
            {bundle.approvals.length === 0 ? (
              <p className="text-sm text-zinc-500">None recorded.</p>
            ) : (
              <ul className="font-mono text-sm text-zinc-300">
                {bundle.approvals.map((a) => (
                  <li key={a.approver} className="break-all">
                    {a.approver} (weight {a.weight})
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="flex gap-2">
            {ACTIONS.map((label) => (
              <button
                key={label}
                type="button"
                disabled
                title="Transactions are disabled while reviewing a bundle"
                className="rounded-lg border border-zinc-800 px-3 py-1.5 text-xs text-zinc-600"
              >
                {label}
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
