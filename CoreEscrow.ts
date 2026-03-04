/**
 * OrangeShield OTC — CoreEscrow Contract
 * OP_NET Testnet Smart Contract (TypeScript/AssemblyScript target)
 * 
 * Responsibilities:
 *   - Create escrow instances
 *   - Assign buyer / seller / 5 arbitrators
 *   - Generate deterministic escrow IDs
 *   - Store escrow metadata on-chain
 */

import { u128, Address, Blockchain, BytesWriter, Revert } from "@btc-vision/btc-runtime/runtime";

// ─── Constants ──────────────────────────────────────────────────────────────
export const ARBITRATOR_COUNT: u8 = 5;
export const PROTOCOL_FEE_BPS: u64 = 200; // 2%
export const MIN_ESCROW_SAT: u128 = u128.fromU64(100_000); // ~0.001 tBTC

// ─── Enums ───────────────────────────────────────────────────────────────────
export enum EscrowStatus {
  CREATED    = 0,
  FUNDED     = 1,
  IN_PROGRESS = 2,
  DISPUTED   = 3,
  RESOLVED   = 4,
  CANCELLED  = 5,
  REFUNDED   = 6,
}

// ─── Structs ─────────────────────────────────────────────────────────────────
export class EscrowRecord {
  escrowId:    string;
  buyer:       Address;
  seller:      Address;
  arbitrators: Address[]; // exactly 5
  totalAmount: u128;
  status:      EscrowStatus;
  createdAt:   u64;
  milestoneCount: u8;
  description: string;
  ipfsMetaHash: string; // optional IPFS pointer for deal terms
}

// ─── Storage Keys ────────────────────────────────────────────────────────────
const ESCROW_STORE_PREFIX = "escrow:";
const ESCROW_COUNTER_KEY  = "escrow_counter";

// ─── CoreEscrow Contract ─────────────────────────────────────────────────────
export class CoreEscrow {
  private counter: u64 = 0;

  /**
   * createEscrow
   * @param buyer        - Bitcoin address of buyer
   * @param seller       - Bitcoin address of seller
   * @param arbitrators  - Array of exactly 5 arbitrator addresses
   * @param totalAmount  - Total escrow value in satoshis
   * @param milestones   - Number of milestone stages (1–10)
   * @param description  - Human-readable deal description
   * @param ipfsHash     - Optional IPFS hash for detailed terms
   */
  createEscrow(
    buyer: Address,
    seller: Address,
    arbitrators: Address[],
    totalAmount: u128,
    milestones: u8,
    description: string,
    ipfsHash: string = ""
  ): string {
    // ── Validation ──────────────────────────────────────────────────────
    if (buyer === seller) {
      throw new Revert("CORE: Buyer and seller cannot be identical");
    }
    if (arbitrators.length !== ARBITRATOR_COUNT) {
      throw new Revert(`CORE: Exactly ${ARBITRATOR_COUNT} arbitrators required`);
    }
    if (u128.lt(totalAmount, MIN_ESCROW_SAT)) {
      throw new Revert("CORE: Amount below minimum escrow threshold");
    }
    if (milestones < 1 || milestones > 10) {
      throw new Revert("CORE: Milestones must be between 1 and 10");
    }

    // ── Deduplication: no duplicate arbitrators ──────────────────────────
    const seen = new Set<string>();
    for (let i = 0; i < arbitrators.length; i++) {
      const addr = arbitrators[i].toString();
      if (seen.has(addr)) {
        throw new Revert("CORE: Duplicate arbitrator address detected");
      }
      seen.add(addr);
    }

    // ── Generate deterministic escrow ID ─────────────────────────────────
    this.counter = Blockchain.getStorageU64(ESCROW_COUNTER_KEY) + 1;
    Blockchain.setStorageU64(ESCROW_COUNTER_KEY, this.counter);

    const escrowId = this._generateEscrowId(buyer, seller, this.counter);

    // ── Build record ──────────────────────────────────────────────────────
    const record: EscrowRecord = {
      escrowId,
      buyer,
      seller,
      arbitrators,
      totalAmount,
      status: EscrowStatus.CREATED,
      createdAt: Blockchain.blockTime(),
      milestoneCount: milestones,
      description,
      ipfsMetaHash: ipfsHash,
    };

    // ── Persist ───────────────────────────────────────────────────────────
    this._saveEscrow(escrowId, record);

    // ── Emit event ────────────────────────────────────────────────────────
    Blockchain.emit("EscrowCreated", {
      escrowId,
      buyer: buyer.toString(),
      seller: seller.toString(),
      totalAmount: totalAmount.toString(),
      milestones: milestones.toString(),
      timestamp: Blockchain.blockTime().toString(),
    });

    return escrowId;
  }

  /**
   * getEscrow - Read escrow record by ID
   */
  getEscrow(escrowId: string): EscrowRecord {
    const record = this._loadEscrow(escrowId);
    if (!record) {
      throw new Revert("CORE: Escrow not found");
    }
    return record;
  }

  /**
   * updateStatus - Called by sibling contracts via internal call
   * Only authorized contracts (Dispute, Refund, MultiSig) may call this.
   */
  updateStatus(escrowId: string, newStatus: EscrowStatus, caller: Address): void {
    this._assertAuthorizedContract(caller);
    const record = this.getEscrow(escrowId);
    record.status = newStatus;
    this._saveEscrow(escrowId, record);

    Blockchain.emit("EscrowStatusUpdated", {
      escrowId,
      newStatus: newStatus.toString(),
      updatedBy: caller.toString(),
      timestamp: Blockchain.blockTime().toString(),
    });
  }

  // ─── Private Helpers ──────────────────────────────────────────────────────

  private _generateEscrowId(buyer: Address, seller: Address, nonce: u64): string {
    const writer = new BytesWriter();
    writer.writeStringWithLength(buyer.toString());
    writer.writeStringWithLength(seller.toString());
    writer.writeU64(nonce);
    writer.writeU64(Blockchain.blockTime());
    const hash = Blockchain.sha256(writer.getBuffer());
    return "ESC-" + hash.slice(0, 16).toUpperCase();
  }

  private _saveEscrow(escrowId: string, record: EscrowRecord): void {
    const key = ESCROW_STORE_PREFIX + escrowId;
    Blockchain.setStorageString(key, JSON.stringify(record));
  }

  private _loadEscrow(escrowId: string): EscrowRecord | null {
    const key = ESCROW_STORE_PREFIX + escrowId;
    const raw = Blockchain.getStorageString(key);
    if (!raw) return null;
    return JSON.parse<EscrowRecord>(raw);
  }

  private _assertAuthorizedContract(caller: Address): void {
    const authorized = Blockchain.getAuthorizedContracts();
    if (!authorized.includes(caller)) {
      throw new Revert("CORE: Caller not authorized to update status");
    }
  }
}
