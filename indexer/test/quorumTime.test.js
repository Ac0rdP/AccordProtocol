import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { reconstructTimeToFirstQuorum } from "../src/events.js";

const NETWORK = "testnet";
const TREASURY = "CTREASURY";
const CREATED = "2026-12-17T12:00:00.000Z";

function action(topic, approver, weight, occurredAt, extra = {}) {
  return {
    topic,
    network: NETWORK,
    contractId: TREASURY,
    occurredAt,
    payload: { id: 7, approver, weight, ...extra.payload },
    ...extra.event,
  };
}

describe("reconstructTimeToFirstQuorum", () => {
  it("uses historical approval weights and keeps the first crossing after a later revoke", () => {
    const result = reconstructTimeToFirstQuorum({
      network: NETWORK,
      treasury: TREASURY,
      proposalId: 7,
      quorumWeight: 5,
      createdAt: CREATED,
      events: [
        action("approved", "bob", 3, "2026-12-17T12:00:40.000Z"),
        action("approved", "alice", 2, "2026-12-17T12:00:10.000Z"),
        action("revoked", "alice", 2, "2026-12-17T12:02:00.000Z"),
        action("approved", "cara", 9, "2026-12-17T12:03:00.000Z"),
      ],
    });

    assert.equal(result.status, "known");
    assert.equal(result.seconds, 40);
    assert.equal(result.crossedAt, "2026-12-17T12:00:40.000Z");
  });

  it("returns unknown, not zero, when configuration is missing or quorum is never reached", () => {
    const events = [action("approved", "alice", 1, "2026-12-17T12:00:10.000Z")];

    const missing = reconstructTimeToFirstQuorum({
      network: "",
      treasury: TREASURY,
      proposalId: 7,
      quorumWeight: 5,
      createdAt: CREATED,
      events,
    });
    assert.equal(missing.status, "unknown");
    assert.equal(missing.seconds, null);
    assert.equal(missing.reason, "missing_configuration");

    const short = reconstructTimeToFirstQuorum({
      network: NETWORK,
      treasury: TREASURY,
      proposalId: 7,
      quorumWeight: 5,
      createdAt: CREATED,
      events,
    });
    assert.equal(short.status, "unknown");
    assert.equal(short.seconds, null);
    assert.equal(short.reason, "quorum_not_reached");
  });

  it("ignores other networks and treasuries, and reports an instant crossing as zero", () => {
    const otherNetwork = action("approved", "alice", 5, "2026-12-17T12:00:01.000Z", {
      event: { network: "mainnet" },
    });
    const otherTreasury = action("approved", "bob", 5, "2026-12-17T12:00:02.000Z", {
      event: { contractId: "COTHER" },
    });
    const instant = action("approved", "cara", 5, CREATED);

    const isolated = reconstructTimeToFirstQuorum({
      network: NETWORK,
      treasury: TREASURY,
      proposalId: 7,
      quorumWeight: 5,
      createdAt: CREATED,
      events: [otherNetwork, otherTreasury],
    });
    assert.equal(isolated.reason, "quorum_not_reached");
    assert.equal(isolated.seconds, null);

    const zero = reconstructTimeToFirstQuorum({
      network: NETWORK,
      treasury: TREASURY,
      proposalId: 7,
      quorumWeight: 5,
      createdAt: CREATED,
      events: [otherNetwork, instant],
    });
    assert.equal(zero.status, "known");
    assert.equal(zero.seconds, 0);
  });

  it("treats an in-scope approval without a historical weight as missing configuration", () => {
    const broken = action("approved", "alice", 5, CREATED);
    delete broken.payload.weight;

    const result = reconstructTimeToFirstQuorum({
      network: NETWORK,
      treasury: TREASURY,
      proposalId: 7,
      quorumWeight: 5,
      createdAt: CREATED,
      events: [broken],
    });

    assert.equal(result.status, "unknown");
    assert.equal(result.seconds, null);
    assert.equal(result.reason, "missing_configuration");
  });
});
