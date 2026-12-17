# @accord-protocol/sdk

Official TypeScript client SDK for **Accord Protocol** multisig treasury smart contracts on Stellar Soroban.

[![npm version](https://img.shields.io/npm/v/@accord-protocol/sdk.svg)](https://www.npmjs.com/package/@accord-protocol/sdk)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)

---

## Features

- **Full Contract Surface**: Wraps every entrypoint and view exposed by `contracts/accord/src/lib.rs`.
- **Zero Secrets Custody**: Signing is delegated via a caller-supplied `signTransaction` callback (compatible with Freighter, Albedo, Ledger, or Keypair).
- **Exact Precision**: All 64-bit and 128-bit integers are represented as native JavaScript `bigint`.
- **Pre-flight Validation**: Addresses (G... and C...) and parameters are validated before any network dispatch.
- **Typed Contract Errors**: Automatically maps on-chain Soroban error codes (1–57) to typed `AccordContractError` classes.
- **Dual Bundle**: Ships ESM, CommonJS, and TypeScript declarations (`sideEffects: false`).
- **Multi-language Codegen**: Generates typed Python and Go clients from the contract ABI ([details](#multi-language-code-generation)).
- **Bundle Budgets**: Per-entry-point size limits and forbidden-import rules keep the package tree-shakeable ([details](#bundle-size-budgets)).
- **Automated Releases**: Versions, changelog, and npm provenance derived from Conventional Commits ([details](#releases)).

---

## Installation

```bash
npm install @accord-protocol/sdk @stellar/stellar-sdk
```

---

## Quickstart

### 1. Initialize the Client

```typescript
import { AccordClient } from "@accord-protocol/sdk";
import type { Transaction } from "@stellar/stellar-sdk";

const client = new AccordClient({
  contractId: "CD4YAMHZETIO3GTHP4JB3SF2LQFQMZ6MW5FUNCTMXYGOVN6AAXDBQKJS",
  rpcUrl: "https://soroban-testnet.stellar.org",
  networkPassphrase: "Test SDF Network ; September 2015",
  // Optional signing callback for state-changing calls:
  signTransaction: async (tx: Transaction) => {
    // e.g. return window.freighter.signTransaction(tx.toXDR());
    return tx;
  },
});
```

### 2. Read Contract State (Simulation Views)

```typescript
// Query multisig owners and threshold
const owners = await client.getOwners();
const threshold = await client.getThreshold();
const isFrozen = await client.isFrozen();

console.log(`Multisig threshold: ${threshold} of ${owners.length} owners`);
console.log(`Emergency freeze status: ${isFrozen}`);

// Read a proposal by ID
const proposal = await client.getProposal(1n);
console.log(`Proposal #${proposal.id} status: ${proposal.status}, approvals: ${proposal.approvals}`);
```

### 3. Create, Approve, and Execute Proposals

```typescript
import { AccordContractError, ContractError } from "@accord-protocol/sdk";

const ownerAddress = "GD5JDFYKNL23W2CQOXW6V57JMGDUQMK2M27B2L67MQK7Y65J42B67I7J";
const recipient = "GB3K5Z7P66V336K3M5O4J2B67I7JGD5JDFYKNL23W2CQOXW6V57JMGDU";
const usdcToken = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

try {
  // 1. Create a transfer proposal (amount in stroops / smallest unit)
  const txHash = await client.createProposal(
    ownerAddress,
    [
      {
        to: recipient,
        token: usdcToken,
        amount: 10000000n, // 1 USDC (7 decimals)
      },
    ],
    "Q4 Contributor Grant",
    BigInt(Math.floor(Date.now() / 1000) + 86400 * 7), // 7 days deadline
    "Grant"
  );
  console.log(`Proposal created: ${txHash}`);

  // 2. Approve proposal
  await client.approve(ownerAddress, 1n);

  // 3. Execute once Ready
  await client.execute(ownerAddress, 1n);
} catch (error) {
  if (error instanceof AccordContractError) {
    if (error.errorCode === ContractError.RecoveryActive) {
      console.error("Treasury is in recovery mode; outflows temporarily locked.");
    } else if (error.errorCode === ContractError.ThresholdNotMet) {
      console.error("Cannot execute: quorum threshold not yet reached.");
    } else {
      console.error(`Contract error [${error.codeName}]: ${error.message}`);
    }
  } else {
    console.error("Submission failed:", error);
  }
}
```

---

## API Overview

### Read Methods (Zero Fees)
- `getProposal(id)`: Returns full proposal details.
- `getProposalsPaged(offset, limit)`: Paginated proposal list.
- `getOwners()`: Returns array of owner addresses.
- `getThreshold()`: Returns current approval threshold.
- `getRequiredQuorumWeight()`: Returns required quorum weight.
- `getTotalWeight()`: Returns total voting weight across all owners.
- `getOwnerWeight(owner)`: Returns voting weight for specified owner.
- `getOwnerWeights()`: Returns list of `{ owner, weight }` records.
- `isOwner(address)`: Checks ownership for given address.
- `hasApproved(id, owner)`: Checks if owner voted on proposal.
- `getProposalApprovalProgress(id)`: Returns cumulative weight vs quorum requirement.
- `getApprovers(id)`: Returns addresses of signers who approved.
- `getTimeLockDelay()`: Returns execution delay in seconds.
- `getTotalProposals()`: Returns total count of proposals created.
- `getVersion()`: Returns contract code version.
- `getStorageVersion()`: Returns on-chain storage schema version.
- `getRoles(address)` / `hasRole(address, role)` / `getRoleMembers(role)`: RBAC queries.
- `getSpendingLimit(owner, token)` / `getRemainingSpendingLimit(owner, token)`: Spending limits.
- `getSpendingWindow(owner, token)` / `getSpentTracker(owner, token)`: Spending window queries.
- `getClassicAsset(identifier)`: Resolves SAC address for `XLM`, `USDC`, `EURC`.
- `getGuardian()`: Returns configured guardian address.
- `isFrozen()`: Checks if contract is frozen.
- `isInRecovery()`: Checks if treasury outflows are in recovery mode.
- `getRecurringPayment(id)` / `getRecurringPaymentsPaged(offset, limit)`: Recurring payment schedules.
- `getNextDisbursementTime(id)` / `getActiveRecurringCount()`: Schedule disbursement queries.

### State-Changing Methods
- `createProposal(...)`: Transfer proposals.
- `createProposalWithAttachment(...)`: Proposals with 32-byte attachment hash.
- `createAssetProposal(...)`: Proposals with classic asset references.
- `createAddOwnerProposal(...)` / `createRemoveOwnerProposal(...)`: Owner changes.
- `createChangeThresholdProposal(...)` / `createChangeWeightProposal(...)`: Governance parameter changes.
- `createSpendingLimitProposal(...)` / `createSpendingWindowProposal(...)`: Spending limits.
- `createRecurringProposal(...)` / `createCancelRecurringProposal(...)`: Recurring schedules.
- `createGrantRoleProposal(...)` / `createRevokeRoleProposal(...)`: RBAC assignments.
- `approve(...)` / `revoke(...)`: Proposal voting.
- `execute(...)`: Execute approved proposals.
- `cancelExpired(...)`: Prune expired proposals.
- `disburseRecurring(...)`: Trigger due recurring payments.
- `setGuardian(...)`: Replace guardian address (multi-auth).
- `freeze(...)` / `unfreeze(...)`: Full emergency stop and resumption.
- `enterRecovery(...)` / `exitRecovery(...)`: Outflow stop and resumption.
- `setClassicAsset(...)`: Map classic asset to SAC address.
- `upgrade(...)`: In-place contract WASM bytecode upgrade.

---

## Multi-language Code Generation

Generate typed clients for other languages from the same contract ABI that the TypeScript SDK wraps. Supported languages: **Python** (dataclasses, `IntEnum`, typed client), **Go** (structs, typed constants, `error`-implementing `ContractError`, typed client), and **Rust** (structs, enums, `Invoker` trait, typed client).

Generated clients are transport-agnostic: they own method names, argument order and types, and delegate the actual Soroban call to an `Invoker` you supply, so signing and secrets stay in your application.

```typescript
import { readFileSync, writeFileSync } from "node:fs";
import { generateClient, parseSorobanSpec } from "@accord-protocol/sdk";

// Produced by: stellar contract info interface --wasm accord.wasm --output json > accord-spec.json
const abi = parseSorobanSpec(readFileSync("accord-spec.json", "utf8"));

const python = generateClient(abi, { language: "python" });
writeFileSync(python.fileName, python.source); // accord_contract_client.py

const go = generateClient(abi, { language: "go", clientName: "Treasury", packageName: "treasury" });
writeFileSync(go.fileName, go.source); // treasury.go

const rust = generateClient(abi, { language: "rust", clientName: "Treasury" });
writeFileSync(rust.fileName, rust.source); // treasury.rs
```

From a checkout, the same thing is available as a CLI:

```bash
npm run build
npm run codegen -- --spec=accord-spec.json --out=generated --lang=python,go,rust
```

| Soroban type | Python | Go | Rust |
|---|---|---|---|
| `u32` / `i32` / `u64` / `i64` | `int` | `uint32` / `int32` / `uint64` / `int64` | `u32` / `i32` / `u64` / `i64` |
| `u128` / `i128` / `u256` / `i256` | `int` | `*big.Int` | `u128` / `i128` / `[u8; 32]` |
| `address` / `string` / `symbol` | `str` | `string` | `String` |
| `bytes` / `BytesN<N>` | `bytes` | `[]byte` / `[N]byte` | `Vec<u8>` / `[u8; N]` |
| `Vec<T>` / `Option<T>` / `Map<K, V>` | `List[T]` / `Optional[T]` / `Dict[K, V]` | `[]T` / `*T` / `map[K]V` | `Vec<T>` / `Option<T>` / `BTreeMap<K, V>` |
| `Result<T, E>` | `T` (errors raised by the invoker) | `(T, error)` | `Result<T, Box<dyn Error>>` |
| `#[contracttype]` struct / enum / union | `@dataclass` / `IntEnum` / tagged dataclass | struct / typed consts / `Tag`+`Values` struct | struct / enum / tagged enum |

`parseSorobanSpec` and `generateClient` throw `AccordValidationError` (with the offending field path) for malformed specs, undeclared type references, unsupported languages and invalid names.

---

## Bundle Size Budgets

The package is `sideEffects: false` and the developer-tooling modules (`codegen`, `release`, `bundle-budget`) never import `AccordClient` or `@stellar/stellar-sdk`, so importing `parseContractError` does not pull in the client. [`bundle-budgets.json`](./bundle-budgets.json) enforces this per entry point: each budget lists the exports to import, a minified and/or gzip limit, and `forbiddenImports` that must not appear in that bundle.

```bash
npm run build
npm run size           # fails with exit code 1 on any violation
npm run size -- --json # machine-readable report
```

The same checks are available programmatically, for example to gate your own app's bundles:

```typescript
import { evaluateBudgets, formatBudgetReport, validateBudgets } from "@accord-protocol/sdk";

const budgets = validateBudgets([
  { name: "errors", exports: ["parseContractError"], maxGzipBytes: "3 KB", forbiddenImports: ["@stellar/stellar-sdk"] },
]);
const report = evaluateBudgets(budgets, [
  { name: "errors", bytes: 7600, gzipBytes: 2500, modules: ["dist/esm/errors.js"] },
]);
console.log(formatBudgetReport(report)); // PASS  errors ...
```

When a change legitimately grows an entry, raise its budget in the same PR and explain why in the description.

---

## React Hooks

Reusable hooks for building web applications and UI integrations:

```typescript
import { useAccordClient, useOwners, useProposal, useProposalActions } from "@accord-protocol/sdk";

function ProposalView({ client, proposalId }: { client: AccordClient; proposalId: number }) {
  const { data: proposal, loading, refetch } = useProposal(client, proposalId);
  const { approve, execute } = useProposalActions(client);

  if (loading) return <div>Loading...</div>;
  return (
    <div>
      <h3>{proposal?.description}</h3>
      <button onClick={() => approve(proposalId)}>Approve</button>
      <button onClick={() => execute(proposalId)}>Execute</button>
    </div>
  );
}
```

---

## Accord CLI

A machine-readable command-line interface for contract operations:

```bash
# Display help and available commands
accord help

# Propose a transfer with JSON output
accord propose --to=GA... --amount=1000 --token=USDC --json

# Approve and execute proposals
accord approve --id=1
accord execute --id=1
```

Programmatic CLI dispatcher is available via `runCli(argv)`:

```typescript
import { runCli } from "@accord-protocol/sdk";

const result = await runCli(["query", "owners", "--json"]);
console.log(result.output);
```

---

## Event Subscriptions

Typed event streams with cursor resumption, deduplication, and polling:

```typescript
import { subscribeEvents } from "@accord-protocol/sdk";

const sub = subscribeEvents(async (cursor) => {
  // Query indexed contract events from API or Horizon/Soroban RPC
  return fetchEventsSince(cursor);
}, { pollIntervalMs: 2500 });

sub.on("proposal_created", (event) => {
  console.log("New proposal created:", event.data);
});

sub.on("proposal_approved", (event) => {
  console.log("Proposal approved:", event.data);
});
```

---

## Resilience & Circuit Breaker

Automatic exponential backoff with jitter and circuit-breaker protection:

```typescript
import { CircuitBreaker, retryWithBackoff, withResilience } from "@accord-protocol/sdk";

const breaker = new CircuitBreaker({ failureThreshold: 3, resetTimeoutMs: 15000 });

// Wrap RPC queries with retry backoff and circuit protection
const owners = await withResilience(
  () => client.getOwners(),
  { retry: { maxRetries: 3, baseDelayMs: 200 }, breaker }
);
```

---

## Cookbook

Runnable recipes for the common flows. Each recipe checks preconditions before spending fees and is typed against `CookbookClient` (a slice of `AccordClient`), so the same code runs on a live client or on the [`MockAccordContract`](#testing-harness) used below.

```typescript
import {
  MockAccordContract,
  approveUntilQuorum,
  collectTreasuryAnalytics,
  executeWhenReady,
  proposeRecurringPayment,
  runTransferLifecycle,
} from "@accord-protocol/sdk";

const [alice, bob, carol] = ["GALICE", "GBOB", "GCAROL"]; // real G... addresses with AccordClient
const now = 1_700_000_000n;
const client = new MockAccordContract({ owners: [alice, bob, carol], threshold: 2, now });

// Create → approve → execute in one call (stops before execute if quorum is short or time-locked).
const { proposal, executeTxHash } = await runTransferLifecycle(client, {
  proposer: alice,
  approvers: [alice, bob, carol], // carol is skipped once quorum is reached
  executor: bob,
  transfers: [{ to: carol, token: "CUSDC", amount: 250_0000000n }],
  description: "Design retainer",
  deadline: now + 86_400n,
  now,
});

// Recurring payroll: propose, then approve and execute like any proposal.
const payroll = await proposeRecurringPayment(client, {
  proposer: alice,
  schedule: {
    recipient: carol, token: "CUSDC", amount: 1_000n, interval_secs: 2_592_000n,
    start_time: now, end_time: 0n, cliff_time: 0n, total_cap: 12_000n, kind: "FixedAmountPerPeriod",
  },
  description: "Monthly payroll",
  deadline: now + 86_400n,
});
await approveUntilQuorum(client, payroll.proposalId, [alice, bob]);
await executeWhenReady(client, bob, payroll.proposalId, { now });

// Analytics: pages through every proposal and aggregates by status, category and token.
const analytics = await collectTreasuryAnalytics(client);
console.log(analytics.activeRecurring, analytics.proposals.executedByToken); // 1 { CUSDC: 2500000000n }
```

| Recipe | Does | Fails early with `AccordValidationError` when |
|---|---|---|
| `proposeTransfer` | `createProposal`, then reads back the proposal id | no transfers |
| `approveUntilQuorum` | approves in order, skipping prior signers and anyone after quorum | no approvers |
| `executeWhenReady` | `execute` once Ready and the time-lock has elapsed | not Ready / still time-locked |
| `runTransferLifecycle` | the three steps above | any of the above |
| `proposeRecurringPayment` | `validateRecurringParams` + `createRecurringProposal` | interval, cap, end or cliff out of contract bounds |
| `summarizeProposals` / `collectTreasuryAnalytics` | counts by status/category, requested vs executed per token, execution rate | — |

Contract rejections are not swallowed: they surface as the client's `AccordContractError`.

---

## Offline Proposal Review

Snapshot proposals, export them as a review folder, check the folder offline,
and compare a snapshot with live state. These helpers treat bundle contents as
untrusted historical data: they parse, hash and compare, and never sign or
submit anything.

```ts
import {
  exportReviewFolder,
  validateReviewFolder,
  verifySnapshotAgainstLive,
} from "@accord-protocol/sdk";

// Export: one canonical JSON file per proposal plus manifest.json with ids and SHA-256 digests.
const snapshots = await Promise.all([1n, 2n].map((id) => client.captureProposalSnapshot(id)));
const { files, complete, missing } = await exportReviewFolder(snapshots, { requestedIds: [1n, 2n, 3n] });
// Duplicate ids throw; ids without a snapshot are listed in `missing` and the manifest is marked incomplete.

// Validate offline: lists missing, modified and unlisted files, and rejects paths outside the folder.
const report = await validateReviewFolder(files);

// Compare with live state: "match", "terms-mismatch", "stale-approvals", "rpc-unavailable" or "wrong-contract".
const result = await verifySnapshotAgainstLive(snapshot, (id) => client.captureProposalSnapshot(BigInt(id)));
```

### Review bundles: export, checksum, compare

A review bundle is one proposal plus its approvals, as plain JSON a reviewer can open without a wallet. Treat it as untrusted historical data: none of these functions signs, submits or calls RPC (except the export, which only reads).

```ts
// Export from one consistent ledger view. The latest ledger is read before and after the
// proposal and approver reads; if they differ the export throws instead of mixing ledgers.
const bundle = await client.exportProposalReviewBundle(7n);

// Checksum over canonical content: key order and approval order do not matter,
// any value change (even one unit of a payment) does.
const digest = await proposalReviewBundleDigest(bundle);
//   or from a file:  accord review-checksum ./proposal-7.json

// Compare two bundles of the same proposal: terms, status and the approval set.
// Bundles for a different network, treasury or proposal id are rejected.
const diff = diffProposalReviewBundles(older, newer);
```

**Integrity versus authenticity.** The digest proves the content has not changed since the digest was computed (integrity). It does not prove who produced the bundle or that its contents are true (authenticity): anyone can edit a bundle and recompute the digest. Share the digest through a separate trusted channel, or sign it, and check live state before acting.

The frontend viewer at `/offline-review` opens a bundle from a local file with no RPC or wallet calls.

## Testing Harness

`MockAccordContract` is a deterministic, in-memory contract with the same method names and signatures as `AccordClient` for the proposal lifecycle (create, approve, revoke, execute, recurring proposals, paging, approval progress). It follows the on-chain rules — ids from 1, per-proposal quorum snapshots, weighted approvals, deadline expiry, time-locks, freeze — and throws the same `AccordContractError` codes. Transaction hashes, ledgers and event ids are counter-based, so assertions are stable.

```typescript
import { ContractError, MockAccordContract, createMockRpcHandler, subscribeEvents } from "@accord-protocol/sdk";

const mock = new MockAccordContract({
  owners: [{ address: "GALICE", weight: 2 }, "GBOB"],
  threshold: 2,
  timeLockDelay: 3_600n,
  now: 1_700_000_000n,
});

await mock.createProposal("GALICE", [{ to: "GBOB", token: "CUSDC", amount: 5n }], "Refund", 1_700_086_400n);
await mock.approve("GALICE", 1n);                       // weight 2 ≥ quorum 2 → Ready
await mock.execute("GBOB", 1n).catch((e) => e.errorCode === ContractError.TimeLockActive); // true
mock.advanceTime(3_600);                                // deterministic clock
await mock.execute("GBOB", 1n);

mock.failNext("approve", new Error("RPC unavailable")); // fault injection for error paths
mock.setFrozen(true);                                   // ContractFrozen on execute

// Event stream: drive subscriptions, or serve it over JSON-RPC 2.0.
const sub = subscribeEvents((cursor) => mock.fetchEvents(cursor), { pollIntervalMs: 10 });
const rpc = createMockRpcHandler(mock);
await rpc({ jsonrpc: "2.0", id: 1, method: "getEvents", params: { cursor: null, limit: 50 } });
sub.stop();
```

The JSON-RPC handler implements `getHealth`, `getLatestLedger` and `getEvents` (decoded events with bigints as strings, not XDR); mount it behind any HTTP server to test polling consumers. The mock does not encode XDR, so code that calls `simulateView`/`executeTransaction` directly still needs a stubbed `rpc.Server`.

---

## Versioned ABI JSON

Publish the contract ABI as a versioned, fingerprinted JSON artifact for tooling and code generation. The artifact records the contract, event-schema and storage-schema versions it was extracted from; serialization is key-sorted so diffs are stable.

```typescript
import { readFileSync, writeFileSync } from "node:fs";
import {
  createVersionedAbi, diffAbi, parseSorobanSpec, parseVersionedAbi, serializeVersionedAbi, versionedAbiFileName,
} from "@accord-protocol/sdk";

const abi = parseSorobanSpec(readFileSync("accord-spec.json", "utf8"));
const artifact = createVersionedAbi(abi, { contractVersion: 1, eventSchemaVersion: 2, storageSchemaVersion: 1 });
writeFileSync(versionedAbiFileName(artifact), serializeVersionedAbi(artifact)); // accord-abi.v1.json

// Consumers verify format and fingerprint before trusting a downloaded artifact.
const published = parseVersionedAbi(readFileSync("accord-abi.v1.json", "utf8"));
const { breaking, removedFunctions } = diffAbi(published, abi);
```

```bash
npm run build
npm run abi:export -- --spec=accord-spec.json --contract-version=1 --event-schema=2 --storage-schema=1 --out=abi
# Gate releases: exits 1 on a breaking diff without a contract-version bump
npm run abi:export -- --spec=accord-spec.json --contract-version=1 --event-schema=2 --storage-schema=1 \
  --previous=abi/accord-abi.v1.json
```

`parseVersionedAbi` throws `AccordValidationError` for invalid JSON, unknown formats, artifacts newer than the SDK supports, malformed ABIs and fingerprint mismatches. `diffAbi` treats additions as compatible and removals or signature/type changes as breaking.

---

## Migrating from SDK API v1

[`MIGRATION.md`](./MIGRATION.md) lists every breaking change with before/after code and the compatibility matrix. The same data is exported (`SDK_V2_BREAKING_CHANGES`, `SDK_COMPATIBILITY_MATRIX`), along with codemods and a contract compatibility check:

```typescript
import { checkCompatibility, readContractSurface, runCodemods } from "@accord-protocol/sdk";

// 1. Is the deployed contract ready for this SDK?
const report = checkCompatibility(await readContractSurface(client));
// { compatible: false, requiredMigrations: ["migrate_to_rbac"], issues: [...] }

// 2. Rewrite mechanical changes and list the rest for review.
const { output, changes, findings } = runCodemods(source);
// output:   proposal.approvals >= threshold  →  proposal.approval_weight >= proposal.quorum_weight
//           err.errorCode === 56             →  err.errorCode === ContractError.DeprecatedEntrypoint
// findings: ProposalExecutedEvent.transfers reads, Unauthorized-only checks, legacy recurring entrypoints
```

---

## Releases

Releases are automated from [Conventional Commits](https://www.conventionalcommits.org/) by `.github/workflows/sdk-release.yml` on every push to `main` that touches `packages/sdk/`:

| Commit | Release |
|---|---|
| `fix:`, `perf:`, `revert:` | patch |
| `feat:` | minor |
| `type!:` or a `BREAKING CHANGE:` footer | major (minor while on `0.x`) |
| anything else (`docs:`, `chore:`, `test:`, ...) | no release |

The workflow runs typecheck, tests, build and size budgets, then `scripts/release.mjs --publish` computes the next version, writes it and the new changelog section into the package, publishes to npm with **provenance attestations**, pushes an `sdk-v<version>` tag and creates a GitHub Release with the notes. The tag is the source of truth for the released version. Preview locally with:

```bash
npm run build && npm run release   # dry run: prints the next version and notes
```

The planner is exported for reuse:

```typescript
import { planRelease } from "@accord-protocol/sdk";

const plan = planRelease("0.1.0", ["feat(sdk): add codegen", "fix: handle empty spec", "docs: typo"]);
console.log(plan?.nextVersion); // "0.2.0"
console.log(plan?.tag);         // "sdk-v0.2.0"
```

---

## License

Apache-2.0
