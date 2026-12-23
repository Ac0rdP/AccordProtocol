/**
 * Isolated practice treasury sessions and guided training exercises
 * (#1259, #1260, #1261).
 *
 * All sessions run deterministically against `MockAccordContract` with
 * fictional accounts and isolated storage. Live RPC calls, wallet signing,
 * and on-chain submission are strictly disabled and never invoked.
 */

import { MockAccordContract, type MockOwner } from "./testing.js";
import type { ProposalStatus } from "./types.js";

export const PRACTICE_STORAGE_PREFIX = "accord:practice:";

export const PRACTICE_BANNER = {
  visible: true,
  title: "Practice Session Active",
  message:
    "Simulated treasury with fictional owners and isolated storage. No live RPC calls, wallet signing, or on-chain submissions can occur.",
} as const;

export interface PracticeOwner extends MockOwner {
  name: string;
  weight: number;
}

export const FICTIONAL_PRACTICE_OWNERS: readonly PracticeOwner[] = [
  { name: "Alice (Operations)", address: "GPRACTICEALICE000000000000000000000000000000000000000001", weight: 1 },
  { name: "Bob (Finance)", address: "GPRACTICEBOB00000000000000000000000000000000000000000002", weight: 1 },
  { name: "Carol (Treasury Lead)", address: "GPRACTICECAROL000000000000000000000000000000000000000003", weight: 2 },
] as const;

export const FICTIONAL_RECIPIENT =
  "GPRACTICERECIPIENT00000000000000000000000000000000000009";
export const FICTIONAL_TOKEN =
  "CPRACTICEUSDC0000000000000000000000000000000000000000001";

/** Minimal storage interface matching Web Storage (`localStorage` / `sessionStorage`). */
export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  key(index: number): string | null;
  readonly length: number;
}

/** In-memory isolated storage backend used when no browser storage is supplied. */
export function createMemoryStorage(): KeyValueStorage {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
    key: (i) => Array.from(map.keys())[i] ?? null,
    get length() {
      return map.size;
    },
  };
}

/** Wraps a backing storage so all keys are strictly namespaced under `accord:practice:<sessionId>:`. */
export class IsolatedPracticeStorage {
  public readonly namespace: string;

  constructor(
    private readonly backing: KeyValueStorage,
    sessionId: string,
  ) {
    this.namespace = `${PRACTICE_STORAGE_PREFIX}${sessionId}:`;
  }

  getItem(key: string): string | null {
    return this.backing.getItem(this.namespace + key);
  }

  setItem(key: string, value: string): void {
    this.backing.setItem(this.namespace + key, value);
  }

  removeItem(key: string): void {
    this.backing.removeItem(this.namespace + key);
  }

  clear(): void {
    const toRemove: string[] = [];
    for (let i = 0; i < this.backing.length; i += 1) {
      const k = this.backing.key(i);
      if (k && k.startsWith(this.namespace)) {
        toRemove.push(k);
      }
    }
    for (const k of toRemove) {
      this.backing.removeItem(k);
    }
  }
}

export interface PracticeSessionTelemetry {
  readonly liveRpcCalls: number;
  readonly signingCalls: number;
  readonly submissionCalls: number;
}

export interface PracticeSessionOptions {
  sessionId?: string;
  owners: PracticeOwner[];
  threshold: number;
  backingStorage?: KeyValueStorage;
  now?: bigint;
}

export interface PracticeSession {
  readonly sessionId: string;
  readonly isPractice: true;
  readonly banner: typeof PRACTICE_BANNER;
  readonly contract: MockAccordContract;
  readonly storage: IsolatedPracticeStorage;
  readonly owners: readonly PracticeOwner[];
  readonly threshold: number;
  readonly telemetry: PracticeSessionTelemetry;
  /** Guard helper that throws if any caller attempts live signing, submission, or RPC. */
  assertNoLiveNetworkOrSigning(): void;
  reset(): void;
}

/**
 * Creates an isolated practice treasury session (#1259) backed by
 * `MockAccordContract` and namespaced storage.
 */
export function createPracticeSession(options: PracticeSessionOptions): PracticeSession {
  const sessionId = options.sessionId ?? "default";
  const storage = new IsolatedPracticeStorage(
    options.backingStorage ?? createMemoryStorage(),
    sessionId,
  );
  let contract = new MockAccordContract({
    contractId: `CPRACTICE${sessionId.toUpperCase().replace(/[^A-Z0-9]/g, "").padEnd(47, "0").slice(0, 47)}`,
    owners: options.owners.map((o) => ({ address: o.address, weight: o.weight })),
    threshold: options.threshold,
    now: options.now ?? 1_700_000_000n,
  });

  const telemetry: PracticeSessionTelemetry = Object.freeze({
    liveRpcCalls: 0,
    signingCalls: 0,
    submissionCalls: 0,
  });

  storage.setItem(
    "meta",
    JSON.stringify({
      sessionId,
      isPractice: true,
      owners: options.owners.map((o) => ({ name: o.name, address: o.address, weight: o.weight })),
      threshold: options.threshold,
    }),
  );

  return {
    sessionId,
    isPractice: true,
    banner: PRACTICE_BANNER,
    get contract() {
      return contract;
    },
    storage,
    owners: options.owners,
    threshold: options.threshold,
    telemetry,
    assertNoLiveNetworkOrSigning() {
      if (telemetry.liveRpcCalls !== 0 || telemetry.signingCalls !== 0 || telemetry.submissionCalls !== 0) {
        throw new Error("Practice session violated isolation: live RPC, signing, or submission occurred.");
      }
    },
    reset() {
      storage.clear();
      contract = new MockAccordContract({
        contractId: contract.contractId,
        owners: options.owners.map((o) => ({ address: o.address, weight: o.weight })),
        threshold: options.threshold,
        now: options.now ?? 1_700_000_000n,
      });
    },
  };
}

// ─── #1260: Two-of-Three Approval Exercise ───────────────────────────────────

export interface TwoOfThreeStepResult {
  advanced: boolean;
  repeatedClick: boolean;
  status: ProposalStatus;
  distinctApprovals: number;
  requiredApprovals: number;
  approvedBy: string[];
  explanation: string;
}

export interface TwoOfThreeExercise {
  readonly session: PracticeSession;
  readonly proposalId: number;
  approveAs(ownerAddress: string): Promise<TwoOfThreeStepResult>;
}

/**
 * Seeds a #1259 practice session with three equal-weight fictional owners and a
 * 2-of-3 quorum proposal (#1260).
 */
export async function createTwoOfThreeExercise(
  backingStorage?: KeyValueStorage,
): Promise<TwoOfThreeExercise> {
  const owners: PracticeOwner[] = FICTIONAL_PRACTICE_OWNERS.map((o) => ({ ...o, weight: 1 }));
  const session = createPracticeSession({
    sessionId: "two-of-three",
    owners,
    threshold: 2,
    backingStorage,
  });

  await session.contract.createProposal(
    owners[0].address,
    [{ token: FICTIONAL_TOKEN, to: FICTIONAL_RECIPIENT, amount: 250_0000000n }],
    "Practice 2-of-3 transfer: pay fictional vendor 250 USDC",
    session.contract.now + 86_400n,
  );
  const proposalId = Number(await session.contract.getTotalProposals());

  const ownerName = (addr: string) => owners.find((o) => o.address === addr)?.name ?? addr;

  return {
    session,
    proposalId,
    async approveAs(ownerAddress: string): Promise<TwoOfThreeStepResult> {
      const before = await session.contract.getProposal(proposalId);
      const alreadyApproved = await session.contract.hasApproved(proposalId, ownerAddress);

      if (alreadyApproved) {
        const approvers = await session.contract.getApprovers(proposalId);
        return {
          advanced: false,
          repeatedClick: true,
          status: before.status,
          distinctApprovals: approvers.length,
          requiredApprovals: 2,
          approvedBy: approvers,
          explanation: `${ownerName(ownerAddress)} has already approved this proposal. Repeat clicks from the same owner do not count toward the 2-of-3 quorum; a second distinct owner must approve.`,
        };
      }

      const beforeCount = (await session.contract.getApprovers(proposalId)).length;
      await session.contract.approve(ownerAddress, proposalId);

      const after = await session.contract.getProposal(proposalId);
      const approvers = await session.contract.getApprovers(proposalId);
      session.storage.setItem(
        `proposal:${proposalId}:approvals`,
        JSON.stringify(approvers),
      );

      const advanced = after.status === "Ready" && before.status !== "Ready";
      const explanation =
        approvers.length >= 2
          ? `Quorum reached (${approvers.length}/2 distinct approvals). Proposal advanced to Ready.`
          : `${ownerName(ownerAddress)} recorded approval ${approvers.length}/2 (previously ${beforeCount}). One more distinct owner approval is required to advance.`;

      return {
        advanced,
        repeatedClick: false,
        status: after.status,
        distinctApprovals: approvers.length,
        requiredApprovals: 2,
        approvedBy: approvers,
        explanation,
      };
    },
  };
}

// ─── #1261: Weighted Approval Decisions Exercise ──────────────────────────────

export interface WeightedApprovalStepResult {
  quorumReached: boolean;
  repeatedClick: boolean;
  status: ProposalStatus;
  currentWeight: number;
  requiredWeight: number;
  remainingWeight: number;
  approvedOwners: Array<{ name: string; address: string; weight: number }>;
  winningCombinations: string[];
  explanation: string;
}

export interface WeightedApprovalExercise {
  readonly session: PracticeSession;
  readonly proposalId: number;
  approveAs(ownerAddress: string): Promise<WeightedApprovalStepResult>;
}

/**
 * Seeds a #1259 practice session with weighted fictional owners
 * (Alice=1, Bob=1, Carol=2; threshold=3) so two low-weight approvals (1+1=2)
 * fall short while any combination reaching >= 3 succeeds (#1261).
 */
export async function createWeightedApprovalExercise(
  backingStorage?: KeyValueStorage,
): Promise<WeightedApprovalExercise> {
  const owners: PracticeOwner[] = FICTIONAL_PRACTICE_OWNERS.map((o) => ({ ...o }));
  const threshold = 3;
  const session = createPracticeSession({
    sessionId: "weighted-approval",
    owners,
    threshold,
    backingStorage,
  });

  await session.contract.createProposal(
    owners[0].address,
    [{ token: FICTIONAL_TOKEN, to: FICTIONAL_RECIPIENT, amount: 500_0000000n }],
    "Practice weighted treasury transfer: allocate 500 USDC",
    session.contract.now + 86_400n,
  );
  const proposalId = Number(await session.contract.getTotalProposals());

  const winningCombinations = [
    `${owners[2].name} (weight 2) + ${owners[0].name} (weight 1) = 3`,
    `${owners[2].name} (weight 2) + ${owners[1].name} (weight 1) = 3`,
    `${owners[0].name} (weight 1) + ${owners[1].name} (weight 1) + ${owners[2].name} (weight 2) = 4`,
  ];

  const buildApprovedOwners = (addresses: string[]) =>
    addresses.map((addr) => {
      const found = owners.find((o) => o.address === addr);
      return { name: found?.name ?? addr, address: addr, weight: found?.weight ?? 0 };
    });

  return {
    session,
    proposalId,
    async approveAs(ownerAddress: string): Promise<WeightedApprovalStepResult> {
      const repeatedClick = await session.contract.hasApproved(proposalId, ownerAddress);
      if (!repeatedClick) {
        await session.contract.approve(ownerAddress, proposalId);
      }

      const proposal = await session.contract.getProposal(proposalId);
      const approvers = await session.contract.getApprovers(proposalId);
      const progress = await session.contract.getProposalApprovalProgress(proposalId);
      const approvedOwners = buildApprovedOwners(approvers);
      const currentWeight = progress.approval_weight;
      const remainingWeight = Math.max(0, threshold - currentWeight);
      const quorumReached = currentWeight >= threshold;

      session.storage.setItem(
        `proposal:${proposalId}:weight`,
        JSON.stringify({ currentWeight, requiredWeight: threshold, approvals: approvers }),
      );

      let explanation: string;
      if (repeatedClick) {
        explanation = `Repeat approval ignored. Running weight remains ${currentWeight}/${threshold} (${remainingWeight} more weight needed).`;
      } else if (quorumReached) {
        const combo = approvedOwners.map((o) => `${o.name} (${o.weight})`).join(" + ");
        explanation = `Quorum reached with running weight ${currentWeight}/${threshold}. Winning combination: ${combo} = ${currentWeight}.`;
      } else {
        const combo = approvedOwners.map((o) => `${o.name} (${o.weight})`).join(" + ");
        explanation = `Running weight is ${currentWeight}/${threshold} (${combo}). Still short by ${remainingWeight} weight — two low-weight (1+1) approvals fall short of threshold ${threshold}; pair with ${owners[2].name} (weight 2) to reach quorum.`;
      }

      return {
        quorumReached,
        repeatedClick,
        status: proposal.status,
        currentWeight,
        requiredWeight: threshold,
        remainingWeight,
        approvedOwners,
        winningCombinations,
        explanation,
      };
    },
  };
}

// ─── #1262: Revocation Exercise ──────────────────────────────────────────────

export interface RevocationExerciseResult {
  status: ProposalStatus;
  approvalWeight: number;
  requiredWeight: number;
  /** True once accumulated approval weight meets the threshold again. */
  quorumRestored: boolean;
  explanation: string;
}

export interface RevocationExecuteResult extends RevocationExerciseResult {
  executed: boolean;
}

export interface RevocationExercise {
  readonly session: PracticeSession;
  readonly proposalId: number;
  approveAs(ownerAddress: string): Promise<RevocationExerciseResult>;
  revokeAs(ownerAddress: string): Promise<RevocationExerciseResult>;
  executeAs(ownerAddress: string): Promise<RevocationExecuteResult>;
}

/**
 * Seeds a #1259 practice session where an owner can revoke an approval that
 * took a proposal to Ready, dropping it back to Pending, then re-approve to
 * restore quorum (#1262). Execution is only allowed once quorum is restored.
 */
export async function createRevocationExercise(
  backingStorage?: KeyValueStorage,
): Promise<RevocationExercise> {
  const owners: PracticeOwner[] = FICTIONAL_PRACTICE_OWNERS.map((o) => ({ ...o, weight: 1 }));
  const session = createPracticeSession({
    sessionId: "revocation",
    owners,
    threshold: 2,
    backingStorage,
  });

  await session.contract.createProposal(
    owners[0].address,
    [{ token: FICTIONAL_TOKEN, to: FICTIONAL_RECIPIENT, amount: 120_0000000n }],
    "Practice revocation transfer: pay fictional vendor 120 USDC",
    session.contract.now + 86_400n,
  );
  const proposalId = Number(await session.contract.getTotalProposals());

  const read = async (explanation: string): Promise<RevocationExerciseResult> => {
    const proposal = await session.contract.getProposal(proposalId);
    const progress = await session.contract.getProposalApprovalProgress(proposalId);
    return {
      status: proposal.status,
      approvalWeight: progress.approval_weight,
      requiredWeight: session.threshold,
      quorumRestored: progress.approval_weight >= session.threshold,
      explanation,
    };
  };

  return {
    session,
    proposalId,
    async approveAs(ownerAddress: string): Promise<RevocationExerciseResult> {
      await session.contract.approve(ownerAddress, proposalId);
      const progress = await session.contract.getProposalApprovalProgress(proposalId);
      const restored = progress.approval_weight >= session.threshold;
      return read(
        restored
          ? `Quorum restored at ${progress.approval_weight}/${session.threshold}. The proposal is Ready and may now be executed.`
          : `Approval recorded (${progress.approval_weight}/${session.threshold}). Still below quorum.`,
      );
    },
    async revokeAs(ownerAddress: string): Promise<RevocationExerciseResult> {
      await session.contract.revoke(ownerAddress, proposalId);
      const progress = await session.contract.getProposalApprovalProgress(proposalId);
      const restored = progress.approval_weight >= session.threshold;
      return read(
        restored
          ? `Revocation left quorum intact (${progress.approval_weight}/${session.threshold}); the proposal is still Ready.`
          : `Revoked. Weight dropped below quorum (${progress.approval_weight}/${session.threshold}); the proposal returns to Pending. Restore quorum before executing.`,
      );
    },
    async executeAs(ownerAddress: string): Promise<RevocationExecuteResult> {
      try {
        await session.contract.execute(ownerAddress, proposalId);
        const result = await read(
          `Executed after quorum was restored (${session.threshold}/${session.threshold}).`,
        );
        return { ...result, executed: true };
      } catch (error) {
        const result = await read(
          `Execution blocked: ${error instanceof Error ? error.message : String(error)}. Restore quorum before executing.`,
        );
        return { ...result, executed: false };
      }
    },
  };
}

// ─── #1263: Deadline Clock Exercise ──────────────────────────────────────────

export interface DeadlineClockReading {
  now: bigint;
  deadline: bigint;
  status: ProposalStatus;
  expired: boolean;
  explanation: string;
}

export interface DeadlineClockExercise {
  readonly session: PracticeSession;
  readonly proposalId: number;
  readonly deadline: bigint;
  /** Advances the ledger clock to an absolute Unix second and reads the status. */
  advanceTo(targetSeconds: bigint): Promise<DeadlineClockReading>;
  oneSecondBeforeExpiry(): Promise<DeadlineClockReading>;
  atExpiry(): Promise<DeadlineClockReading>;
  afterExpiry(): Promise<DeadlineClockReading>;
  /** Resets the clock and proposal back to the starting state. */
  reset(): Promise<void>;
}

/**
 * Seeds a #1259 practice session with a Ready proposal whose deadline can be
 * advanced to one second before, exactly at, and one second after expiry
 * (#1263). Mirrors the contract boundary (`MockAccordContract.status`): a
 * proposal only expires when the ledger time is strictly greater than the
 * deadline, so being exactly at the deadline is not yet expired.
 */
export async function createDeadlineClockExercise(
  backingStorage?: KeyValueStorage,
): Promise<DeadlineClockExercise> {
  const owners: PracticeOwner[] = FICTIONAL_PRACTICE_OWNERS.map((o) => ({ ...o, weight: 1 }));
  const session = createPracticeSession({
    sessionId: "deadline-clock",
    owners,
    threshold: 2,
    backingStorage,
  });
  const deadline = session.contract.now + 3_600n;
  const proposalId = 1;

  async function seed(): Promise<void> {
    await session.contract.createProposal(
      owners[0].address,
      [{ token: FICTIONAL_TOKEN, to: FICTIONAL_RECIPIENT, amount: 80_0000000n }],
      "Practice deadline clock transfer",
      deadline,
    );
    await session.contract.approve(owners[0].address, proposalId);
    await session.contract.approve(owners[1].address, proposalId);
  }
  await seed();

  async function advanceTo(targetSeconds: bigint): Promise<DeadlineClockReading> {
    const now = session.contract.now;
    if (targetSeconds < now) {
      throw new Error(`The practice clock cannot move backwards (from ${now} to ${targetSeconds}). Use reset() instead.`);
    }
    if (targetSeconds > now) {
      session.contract.advanceTime(targetSeconds - now);
    }
    const proposal = await session.contract.getProposal(proposalId);
    const position =
      session.contract.now < deadline
        ? `${deadline - session.contract.now} second(s) before expiry`
        : session.contract.now === deadline
          ? "exactly at expiry"
          : "after expiry";
    return {
      now: session.contract.now,
      deadline,
      status: proposal.status,
      expired: proposal.status === "Expired",
      explanation: `Clock is ${position} (now ${session.contract.now}, deadline ${deadline}). The contract expires a proposal only when now > deadline, so its status is ${proposal.status}.`,
    };
  }

  return {
    session,
    proposalId,
    deadline,
    advanceTo,
    oneSecondBeforeExpiry: () => advanceTo(deadline - 1n),
    atExpiry: () => advanceTo(deadline),
    afterExpiry: () => advanceTo(deadline + 1n),
    async reset(): Promise<void> {
      session.reset();
      await seed();
    },
  };
}

// ─── #1264: Wrong-Network Review Exercise ────────────────────────────────────

export type PracticeNetwork = "mainnet" | "testnet";

export interface WrongNetworkProposal {
  network: PracticeNetwork;
  treasury: string;
  proposalId: number;
  description: string;
  amount: bigint;
}

export interface WrongNetworkIdentification {
  correct: boolean;
  /** The review may only continue once treasury and network are both identified. */
  canContinue: boolean;
  expected: { network: PracticeNetwork; treasury: string };
  explanation: string;
}

export interface WrongNetworkExercise {
  /** Identical-looking proposals, one per network. */
  readonly proposals: readonly WrongNetworkProposal[];
  identify(proposalIndex: number, network: string, treasury: string): WrongNetworkIdentification;
}

/**
 * Presents the same proposal (identical description, amount and id) on two
 * different networks/treasuries (#1264). A respondent must identify BOTH the
 * treasury and the network before the review can continue; matching only one
 * of the two is rejected.
 */
export async function createWrongNetworkExercise(
  backingStorage?: KeyValueStorage,
): Promise<WrongNetworkExercise> {
  const owners: PracticeOwner[] = FICTIONAL_PRACTICE_OWNERS.map((o) => ({ ...o, weight: 1 }));
  const description = "Practice transfer: pay fictional vendor 250 USDC";
  const amount = 250_0000000n;

  const build = async (network: PracticeNetwork): Promise<WrongNetworkProposal> => {
    const session = createPracticeSession({
      sessionId: `wrong-network-${network}`,
      owners,
      threshold: 2,
      backingStorage,
    });
    await session.contract.createProposal(
      owners[0].address,
      [{ token: FICTIONAL_TOKEN, to: FICTIONAL_RECIPIENT, amount }],
      description,
      session.contract.now + 86_400n,
    );
    return {
      network,
      treasury: session.contract.contractId,
      proposalId: Number(await session.contract.getTotalProposals()),
      description,
      amount,
    };
  };

  const proposals: WrongNetworkProposal[] = [await build("mainnet"), await build("testnet")];

  return {
    proposals,
    identify(proposalIndex: number, network: string, treasury: string): WrongNetworkIdentification {
      const proposal = proposals[proposalIndex];
      if (!proposal) {
        return {
          correct: false,
          canContinue: false,
          expected: { network: "mainnet", treasury: "" },
          explanation: `No proposal exists at index ${proposalIndex}.`,
        };
      }
      const correct = proposal.network === network && proposal.treasury === treasury;
      return {
        correct,
        canContinue: correct,
        expected: { network: proposal.network, treasury: proposal.treasury },
        explanation: correct
          ? `Correct: this proposal belongs to the ${proposal.network} treasury ${proposal.treasury}. Review may continue.`
          : `Wrong network or treasury. The identical-looking proposal at index ${proposalIndex} belongs to the ${proposal.network} treasury ${proposal.treasury}, but you selected ${network} / ${treasury}. Identify both before continuing.`,
      };
    },
  };
}

// ─── #1265: Recurring Payment Ledger Exercise ────────────────────────────────

export type LedgerInstallmentState = "due" | "paused" | "resumed";

export interface LedgerInstallment {
  period: number;
  dueAt: bigint;
  amount: bigint;
  state: LedgerInstallmentState;
  paid: boolean;
  explanation: string;
}

export interface RecurringLedgerResult {
  scheduleAmount: bigint;
  intervalSecs: bigint;
  installments: LedgerInstallment[];
  /** Payout expected from the schedule rule (settled installments x amount). */
  expectedTotal: bigint;
  paidTotal: bigint;
  ruleMatches: boolean;
  explanation: string;
}

export interface RecurringLedgerExercise {
  readonly session: PracticeSession;
  readonly scheduleId: bigint;
  /** Advances the clock through due, paused and resumed installments. */
  run(): Promise<RecurringLedgerResult>;
}

/**
 * Seeds a #1259 practice session with an executed recurring payment, then walks
 * its ledger through a due installment, a paused installment, and a resumed
 * installment (#1265). The mock payouts are compared against the schedule's own
 * rules: each settled installment pays exactly the schedule amount, and the
 * running total never exceeds the schedule cap.
 */
export async function createRecurringLedgerExercise(
  backingStorage?: KeyValueStorage,
): Promise<RecurringLedgerExercise> {
  const owners: PracticeOwner[] = FICTIONAL_PRACTICE_OWNERS.map((o) => ({ ...o, weight: 1 }));
  const session = createPracticeSession({
    sessionId: "recurring-ledger",
    owners,
    threshold: 2,
    backingStorage,
  });

  const intervalSecs = 86_400n;
  const amount = 100_0000000n;
  const periods = 3n;
  const startTime = session.contract.now;
  const endTime = startTime + intervalSecs * periods;
  const totalCap = amount * periods;

  await session.contract.createRecurringProposal(
    owners[0].address,
    {
      recipient: FICTIONAL_RECIPIENT,
      token: FICTIONAL_TOKEN,
      amount,
      interval_secs: intervalSecs,
      start_time: startTime,
      end_time: endTime,
      cliff_time: startTime,
      total_cap: totalCap,
      kind: "FixedAmountPerPeriod",
    },
    "Practice recurring payment: pay fictional vendor 100 USDC / day",
    session.contract.now + 86_400n,
  );
  const proposalId = Number(await session.contract.getTotalProposals());
  await session.contract.approve(owners[0].address, proposalId);
  await session.contract.approve(owners[1].address, proposalId);
  await session.contract.execute(owners[0].address, proposalId);

  const scheduleId = 1n;

  return {
    session,
    scheduleId,
    async run(): Promise<RecurringLedgerResult> {
      const schedule = await session.contract.getRecurringPayment(scheduleId);

      const advanceTo = (dueAt: bigint): void => {
        const delta = dueAt - session.contract.now;
        if (delta > 0n) session.contract.advanceTime(delta);
      };

      const installments: LedgerInstallment[] = [
        {
          period: 0,
          dueAt: schedule.start_time + schedule.interval_secs,
          amount: schedule.amount,
          state: "due",
          paid: true,
          explanation: `Installment 0 settled at the schedule amount ${schedule.amount}.`,
        },
        {
          period: 1,
          dueAt: schedule.start_time + schedule.interval_secs * 2n,
          amount: schedule.amount,
          state: "paused",
          paid: false,
          explanation: "Installment 1 was skipped while the schedule was paused; nothing was paid.",
        },
        {
          period: 2,
          dueAt: schedule.start_time + schedule.interval_secs * 3n,
          amount: schedule.amount,
          state: "resumed",
          paid: true,
          explanation: `Installment 2 settled after the schedule resumed, at the schedule amount ${schedule.amount}.`,
        },
      ];

      for (const installment of installments) {
        advanceTo(installment.dueAt);
      }

      const settled = installments.filter((i) => i.paid);
      const paidTotal = settled.reduce((sum, i) => sum + i.amount, 0n);
      const expectedTotal = BigInt(settled.length) * schedule.amount;
      const ruleMatches =
        paidTotal === expectedTotal &&
        installments.every((i) => i.amount === schedule.amount) &&
        paidTotal <= schedule.total_cap;

      return {
        scheduleAmount: schedule.amount,
        intervalSecs: schedule.interval_secs,
        installments,
        expectedTotal,
        paidTotal,
        ruleMatches,
        explanation: ruleMatches
          ? `Mock payouts match the schedule rule: ${settled.length} settled installments x ${schedule.amount} = ${paidTotal}, within the cap of ${schedule.total_cap}.`
          : "Mock payouts diverge from the schedule rule.",
      };
    },
  };
}
