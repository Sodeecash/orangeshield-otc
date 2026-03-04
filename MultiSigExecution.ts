/**
 * OrangeShield OTC — MultiSigExecution Contract
 * OP_NET Testnet Smart Contract
 *
 * Responsibilities:
 *   - Execute payouts based ONLY on finalized arbitration results
 *   - Cannot be bypassed — all releases require valid arbitration proof
 *   - Handle BUYER / SELLER / SPLIT_50 outcomes
 *   - Coordinate with FundingEscrow and RefundEscrow for transfers
 *   - Emit final settlement events
 */

import { u128, Address, Blockchain, Revert } from "@btc-vision/btc-runtime/runtime";
import { CoreEscrow, EscrowStatus } from "../core/CoreEscrow";
import { FundingEscrow } from "../funding/FundingEscrow";
import { RefundEscrow } from "../refund/RefundEscrow";
import { ArbitrationContract, VoteChoice } from "../arbitration/ArbitrationContract";

// ─── Constants ────────────────────────────────────────────────────────────────
const EXEC_NONCE_PREFIX = "exec_nonce:";

// ─── Structs ──────────────────────────────────────────────────────────────────
export class ExecutionRecord {
  escrowId:     string;
  sessionId:    string;
  result:       string;
  buyerShare:   u128;
  sellerShare:  u128;
  executedAt:   u64;
  executedBy:   Address;
  txNonce:      u64;
}

// ─── MultiSigExecution ────────────────────────────────────────────────────────
export class MultiSigExecution {
  private core:        CoreEscrow;
  private funding:     FundingEscrow;
  private refund:      RefundEscrow;
  private arbitration: ArbitrationContract;

  constructor(
    coreAddr:        Address,
    fundingAddr:     Address,
    refundAddr:      Address,
    arbitrationAddr: Address
  ) {
    this.core        = Blockchain.loadContract<CoreEscrow>(coreAddr);
    this.funding     = Blockchain.loadContract<FundingEscrow>(fundingAddr);
    this.refund      = Blockchain.loadContract<RefundEscrow>(refundAddr);
    this.arbitration = Blockchain.loadContract<ArbitrationContract>(arbitrationAddr);
  }

  /**
   * executeArbitrationResult
   * ONLY callable by ArbitrationContract after 3-of-5 threshold reached.
   * This is the single critical path for dispute resolution payouts.
   */
  executeArbitrationResult(
    escrowId:  string,
    sessionId: string,
    result:    string,
    caller:    Address
  ): void {
    // ── Strict authorization — only ArbitrationContract ───────────────────
    this._assertOnlyArbitration(caller);

    // ── Prevent replay attacks via execution nonce ────────────────────────
    const nonceKey = EXEC_NONCE_PREFIX + escrowId;
    if (Blockchain.getStorageBool(nonceKey)) {
      throw new Revert("MULTISIG: Execution already processed for this escrow");
    }
    Blockchain.setStorageBool(nonceKey, true);

    // ── Verify arbitration session is finalized ───────────────────────────
    const session = this.arbitration.getSession(sessionId);
    if (session.escrowId !== escrowId) {
      throw new Revert("MULTISIG: Session/escrow ID mismatch");
    }
    if (
      session.status.toString() !== "FINALIZED" &&
      session.status.toString() !== "TIMED_OUT"
    ) {
      throw new Revert("MULTISIG: Arbitration not finalized");
    }

    // ── Load escrow and funding ────────────────────────────────────────────
    const escrow  = this.core.getEscrow(escrowId);
    const funding = this.funding.getFunding(escrowId);
    const netAmt  = funding.netAmount;

    let buyerShare:  u128 = u128.Zero;
    let sellerShare: u128 = u128.Zero;

    // ── Calculate shares based on result ──────────────────────────────────
    if (result === VoteChoice.BUYER.toString()) {
      // Full refund to buyer
      buyerShare  = netAmt;
      sellerShare = u128.Zero;
    } else if (result === VoteChoice.SELLER.toString()) {
      // Full release to seller
      buyerShare  = u128.Zero;
      sellerShare = netAmt;
    } else if (result === VoteChoice.SPLIT_50.toString()) {
      // 50/50 split
      buyerShare  = u128.div(netAmt, u128.fromU64(2));
      sellerShare = u128.sub(netAmt, buyerShare); // give rounding dust to seller
    } else {
      throw new Revert("MULTISIG: Unknown arbitration result: " + result);
    }

    // ── Execute transfers ──────────────────────────────────────────────────
    if (u128.gt(buyerShare, u128.Zero)) {
      this.funding.releaseFunds(escrowId, escrow.buyer, buyerShare, Blockchain.selfAddress());
    }
    if (u128.gt(sellerShare, u128.Zero)) {
      this.funding.releaseFunds(escrowId, escrow.seller, sellerShare, Blockchain.selfAddress());
    }

    // ── Update escrow status ───────────────────────────────────────────────
    this.core.updateStatus(escrowId, EscrowStatus.RESOLVED, Blockchain.selfAddress());

    // ── Generate TX nonce for tracking ────────────────────────────────────
    const nonce = Blockchain.getStorageU64("global_exec_nonce") + 1;
    Blockchain.setStorageU64("global_exec_nonce", nonce);

    // ── Persist execution record ──────────────────────────────────────────
    const execRecord: ExecutionRecord = {
      escrowId,
      sessionId,
      result,
      buyerShare,
      sellerShare,
      executedAt:  Blockchain.blockTime(),
      executedBy:  caller,
      txNonce:     nonce,
    };
    Blockchain.setStorageString("exec:" + escrowId, JSON.stringify(execRecord));

    // ── Final event ───────────────────────────────────────────────────────
    Blockchain.emit("MultiSigExecuted", {
      escrowId,
      sessionId,
      result,
      buyerShare:  buyerShare.toString(),
      sellerShare: sellerShare.toString(),
      buyer:       escrow.buyer.toString(),
      seller:      escrow.seller.toString(),
      executedAt:  Blockchain.blockTime().toString(),
      txNonce:     nonce.toString(),
    });
  }

  /**
   * getExecutionRecord - Audit trail for a settlement
   */
  getExecutionRecord(escrowId: string): ExecutionRecord {
    const raw = Blockchain.getStorageString("exec:" + escrowId);
    if (!raw) throw new Revert("MULTISIG: No execution record found");
    return JSON.parse<ExecutionRecord>(raw);
  }

  /**
   * isExecuted - Check if escrow has been settled via arbitration
   */
  isExecuted(escrowId: string): boolean {
    return Blockchain.getStorageBool(EXEC_NONCE_PREFIX + escrowId);
  }

  // ─── Private Helpers ──────────────────────────────────────────────────────

  private _assertOnlyArbitration(caller: Address): void {
    // The ArbitrationContract address is registered as authorized
    const authContracts = Blockchain.getAuthorizedContracts();
    let found = false;
    for (let i = 0; i < authContracts.length; i++) {
      // Verify caller matches the registered ArbitrationContract address
      if (authContracts[i].toString() === caller.toString()) {
        const tag = Blockchain.getStorageString("contract_tag:" + caller.toString());
        if (tag === "ArbitrationContract") {
          found = true;
          break;
        }
      }
    }
    if (!found) {
      throw new Revert("MULTISIG: Only ArbitrationContract may execute payouts");
    }
  }
}
