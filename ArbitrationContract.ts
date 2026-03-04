/**
 * OrangeShield OTC — ArbitrationContract
 * OP_NET Testnet Smart Contract
 *
 * Responsibilities:
 *   - Open arbitration sessions tied to disputes
 *   - Accept votes from 5 designated arbitrators
 *   - Prevent double voting
 *   - Require 3-of-5 majority to finalize
 *   - Dispatch result to MultiSig Execution Contract
 *   - Slash non-participating arbitrators' stake
 */

import { Address, Blockchain, Revert } from "@btc-vision/btc-runtime/runtime";
import { StakingContract } from "../staking/StakingContract";
import { MultiSigExecution } from "../multisig/MultiSigExecution";

// ─── Constants ────────────────────────────────────────────────────────────────
const VOTE_THRESHOLD:         u8   = 3;   // 3-of-5
const ARBITRATION_TIMEOUT:    u64  = 72 * 60 * 60; // 72 hours in seconds
const SLASH_PERCENT_BPS:      u64  = 1000; // 10% of stake slashed for non-participation

// ─── Enums ────────────────────────────────────────────────────────────────────
export enum VoteChoice {
  UNVOTED  = 0,
  BUYER    = 1,  // Rule in favor of buyer (refund)
  SELLER   = 2,  // Rule in favor of seller (release)
  SPLIT_50 = 3,  // 50/50 split
}

export enum ArbitrationStatus {
  OPEN       = 0,
  VOTING     = 1,
  FINALIZED  = 2,
  TIMED_OUT  = 3,
}

// ─── Structs ─────────────────────────────────────────────────────────────────
export class ArbitrationSession {
  sessionId:    string;
  escrowId:     string;
  disputeId:    string;
  arbitrators:  Address[];
  votes:        VoteChoice[]; // index matches arbitrators array
  hasVoted:     boolean[];
  status:       ArbitrationStatus;
  openedAt:     u64;
  finalizedAt:  u64;
  result:       VoteChoice;
  buyerVotes:   u8;
  sellerVotes:  u8;
  splitVotes:   u8;
}

// ─── ArbitrationContract ─────────────────────────────────────────────────────
export class ArbitrationContract {
  private staking:  StakingContract;
  private multiSig: MultiSigExecution;

  constructor(stakingAddress: Address, multiSigAddress: Address) {
    this.staking  = Blockchain.loadContract<StakingContract>(stakingAddress);
    this.multiSig = Blockchain.loadContract<MultiSigExecution>(multiSigAddress);
  }

  /**
   * openArbitration - Called by DisputeEscrow after dispute is created
   */
  openArbitration(
    escrowId:    string,
    disputeId:   string,
    arbitrators: Address[],
    caller:      Address
  ): string {
    this._assertAuthorized(caller);

    if (arbitrators.length !== 5) {
      throw new Revert("ARBITRATION: Must have exactly 5 arbitrators");
    }

    const sessionId = "ARB-" + disputeId;
    const session: ArbitrationSession = {
      sessionId,
      escrowId,
      disputeId,
      arbitrators,
      votes:       [VoteChoice.UNVOTED, VoteChoice.UNVOTED, VoteChoice.UNVOTED, VoteChoice.UNVOTED, VoteChoice.UNVOTED],
      hasVoted:    [false, false, false, false, false],
      status:      ArbitrationStatus.VOTING,
      openedAt:    Blockchain.blockTime(),
      finalizedAt: 0,
      result:      VoteChoice.UNVOTED,
      buyerVotes:  0,
      sellerVotes: 0,
      splitVotes:  0,
    };

    this._saveSession(sessionId, session);

    // Notify all arbitrators via events
    for (let i = 0; i < arbitrators.length; i++) {
      Blockchain.emit("ArbitratorNotified", {
        sessionId,
        escrowId,
        arbitrator: arbitrators[i].toString(),
        deadline:   (session.openedAt + ARBITRATION_TIMEOUT).toString(),
      });
    }

    Blockchain.emit("ArbitrationOpened", {
      sessionId,
      escrowId,
      disputeId,
      timestamp: session.openedAt.toString(),
    });

    return sessionId;
  }

  /**
   * castVote - Arbitrator submits their vote
   */
  castVote(sessionId: string, vote: VoteChoice, caller: Address): void {
    // ── Anti-bot delay ────────────────────────────────────────────────────
    this._enforceAntiBot(caller);

    const session = this._loadSession(sessionId);
    if (session.status !== ArbitrationStatus.VOTING) {
      throw new Revert("ARBITRATION: Session is not in VOTING state");
    }

    // ── Check timeout ─────────────────────────────────────────────────────
    const now = Blockchain.blockTime();
    if (now - session.openedAt > ARBITRATION_TIMEOUT) {
      this._handleTimeout(session);
      throw new Revert("ARBITRATION: Voting period has expired");
    }

    // ── Verify caller is an assigned arbitrator ───────────────────────────
    let arbitratorIndex: i32 = -1;
    for (let i = 0; i < session.arbitrators.length; i++) {
      if (session.arbitrators[i].toString() === caller.toString()) {
        arbitratorIndex = i;
        break;
      }
    }
    if (arbitratorIndex < 0) {
      throw new Revert("ARBITRATION: Caller is not an assigned arbitrator");
    }

    // ── Prevent double voting ─────────────────────────────────────────────
    if (session.hasVoted[arbitratorIndex]) {
      throw new Revert("ARBITRATION: Arbitrator has already voted");
    }

    // ── Validate vote choice ──────────────────────────────────────────────
    if (vote === VoteChoice.UNVOTED) {
      throw new Revert("ARBITRATION: Invalid vote choice");
    }

    // ── Verify arbitrator has minimum stake ───────────────────────────────
    if (!this.staking.hasMinimumStake(caller)) {
      throw new Revert("ARBITRATION: Arbitrator does not meet minimum stake requirement");
    }

    // ── Record vote ───────────────────────────────────────────────────────
    session.votes[arbitratorIndex]    = vote;
    session.hasVoted[arbitratorIndex] = true;

    if (vote === VoteChoice.BUYER)    session.buyerVotes++;
    if (vote === VoteChoice.SELLER)   session.sellerVotes++;
    if (vote === VoteChoice.SPLIT_50) session.splitVotes++;

    this._saveSession(sessionId, session);

    // ── Update arbitrator reputation ───────────────────────────────────────
    this.staking.incrementReputation(caller, 10); // +10 rep for participation

    Blockchain.emit("VoteCast", {
      sessionId,
      arbitrator: caller.toString(),
      voteIndex:  arbitratorIndex.toString(),
      timestamp:  now.toString(),
    });

    // ── Check if threshold reached ────────────────────────────────────────
    this._checkAndFinalize(session);
  }

  /**
   * finalizeArbitration - Can be called by anyone after timeout as fallback
   */
  finalizeArbitration(sessionId: string): void {
    const session = this._loadSession(sessionId);
    if (session.status === ArbitrationStatus.FINALIZED) {
      throw new Revert("ARBITRATION: Already finalized");
    }
    const now = Blockchain.blockTime();
    if (now - session.openedAt < ARBITRATION_TIMEOUT) {
      throw new Revert("ARBITRATION: Timeout not yet reached");
    }
    this._handleTimeout(session);
  }

  /**
   * getSession - Read arbitration session
   */
  getSession(sessionId: string): ArbitrationSession {
    return this._loadSession(sessionId);
  }

  /**
   * getSessionByEscrow - Convenience lookup
   */
  getSessionByEscrow(escrowId: string): ArbitrationSession {
    const id = Blockchain.getStorageString("arb_session:" + escrowId);
    if (!id) throw new Revert("ARBITRATION: No session for escrow");
    return this._loadSession(id);
  }

  // ─── Private Helpers ──────────────────────────────────────────────────────

  private _checkAndFinalize(session: ArbitrationSession): void {
    let winner = VoteChoice.UNVOTED;

    if (session.buyerVotes  >= VOTE_THRESHOLD) winner = VoteChoice.BUYER;
    if (session.sellerVotes >= VOTE_THRESHOLD) winner = VoteChoice.SELLER;
    if (session.splitVotes  >= VOTE_THRESHOLD) winner = VoteChoice.SPLIT_50;

    if (winner !== VoteChoice.UNVOTED) {
      session.result      = winner;
      session.status      = ArbitrationStatus.FINALIZED;
      session.finalizedAt = Blockchain.blockTime();
      this._saveSession(session.sessionId, session);

      // Slash non-voters
      this._slashNonVoters(session);

      // Dispatch to MultiSig
      this.multiSig.executeArbitrationResult(
        session.escrowId,
        session.sessionId,
        winner.toString(),
        Blockchain.selfAddress()
      );

      Blockchain.emit("ArbitrationFinalized", {
        sessionId:   session.sessionId,
        escrowId:    session.escrowId,
        result:      winner.toString(),
        buyerVotes:  session.buyerVotes.toString(),
        sellerVotes: session.sellerVotes.toString(),
        splitVotes:  session.splitVotes.toString(),
        finalizedAt: session.finalizedAt.toString(),
      });
    }
  }

  private _handleTimeout(session: ArbitrationSession): void {
    // Determine winner by plurality, or default to refund (buyer)
    let winner = VoteChoice.BUYER; // safe default

    const max = Math.max(
      Math.max(session.buyerVotes, session.sellerVotes),
      session.splitVotes
    );
    if (max > 0) {
      if (session.buyerVotes  === max) winner = VoteChoice.BUYER;
      else if (session.sellerVotes === max) winner = VoteChoice.SELLER;
      else winner = VoteChoice.SPLIT_50;
    }

    session.status      = ArbitrationStatus.TIMED_OUT;
    session.result      = winner;
    session.finalizedAt = Blockchain.blockTime();
    this._saveSession(session.sessionId, session);

    // Slash ALL non-voters more heavily on timeout
    this._slashNonVoters(session);

    // Penalize reputation for non-voters
    for (let i = 0; i < session.arbitrators.length; i++) {
      if (!session.hasVoted[i]) {
        this.staking.decrementReputation(session.arbitrators[i], 50); // -50 rep
      }
    }

    this.multiSig.executeArbitrationResult(
      session.escrowId,
      session.sessionId,
      winner.toString(),
      Blockchain.selfAddress()
    );

    Blockchain.emit("ArbitrationTimedOut", {
      sessionId: session.sessionId,
      escrowId:  session.escrowId,
      result:    winner.toString(),
    });
  }

  private _slashNonVoters(session: ArbitrationSession): void {
    for (let i = 0; i < session.arbitrators.length; i++) {
      if (!session.hasVoted[i]) {
        this.staking.slashStake(session.arbitrators[i], SLASH_PERCENT_BPS, Blockchain.selfAddress());
        Blockchain.emit("ArbitratorSlashed", {
          arbitrator: session.arbitrators[i].toString(),
          sessionId:  session.sessionId,
          reason:     "Non-participation",
        });
      }
    }
  }

  private _saveSession(sessionId: string, s: ArbitrationSession): void {
    Blockchain.setStorageString("arb:" + sessionId, JSON.stringify(s));
    Blockchain.setStorageString("arb_session:" + s.escrowId, sessionId);
  }

  private _loadSession(sessionId: string): ArbitrationSession {
    const raw = Blockchain.getStorageString("arb:" + sessionId);
    if (!raw) throw new Revert("ARBITRATION: Session not found");
    return JSON.parse<ArbitrationSession>(raw);
  }

  private _enforceAntiBot(caller: Address): void {
    const key  = "antibot_arb:" + caller.toString();
    const last = Blockchain.getStorageU64(key);
    const now  = Blockchain.blockTime();
    if (last > 0 && now - last < 5) {
      throw new Revert("ARBITRATION: Anti-bot delay — wait 5 seconds");
    }
    Blockchain.setStorageU64(key, now);
  }

  private _assertAuthorized(caller: Address): void {
    if (!Blockchain.getAuthorizedContracts().includes(caller)) {
      throw new Revert("ARBITRATION: Unauthorized");
    }
  }
}
