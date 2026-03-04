/**
 * OrangeShield OTC — StakingContract
 * OP_NET Testnet Smart Contract
 *
 * Responsibilities:
 *   - Accept tBTC stake deposits from arbitrator candidates
 *   - Enforce minimum 0.001 tBTC stake
 *   - Slashable stake (for non-participation, malicious voting)
 *   - Reputation scoring system
 *   - Arbitrator selection weighting based on stake + reputation
 *   - Fee reward distribution to stakers
 */

import { u128, Address, Blockchain, Revert, TransactionInput } from "@btc-vision/btc-runtime/runtime";

// ─── Constants ────────────────────────────────────────────────────────────────
export const MIN_STAKE_SAT: u128 = u128.fromU64(100_000); // 0.001 tBTC = 100,000 sat
const MAX_REPUTATION:        u64  = 10_000;
const INITIAL_REPUTATION:    u64  = 1_000;
const STAKER_STORE_PREFIX         = "staker:";
const STAKER_LIST_KEY             = "staker_list";
const TOTAL_STAKED_KEY            = "total_staked";

// ─── Structs ──────────────────────────────────────────────────────────────────
export class StakerRecord {
  address:        Address;
  stakedAmount:   u128;
  reputation:     u64;   // 0–10,000
  casesHandled:   u64;
  casesWon:       u64;   // voted with majority
  slashCount:     u8;
  isActive:       boolean;
  registeredAt:   u64;
  lastActiveAt:   u64;
  pendingRewards: u128;
  totalEarned:    u128;
}

// ─── StakingContract ──────────────────────────────────────────────────────────
export class StakingContract {

  /**
   * registerAndStake
   * Arbitrator deposits tBTC to register as a potential arbitrator.
   * The deposit UTXO value must be >= MIN_STAKE_SAT.
   */
  registerAndStake(tx: TransactionInput): void {
    // ── Anti-bot ─────────────────────────────────────────────────────────
    this._enforceAntiBot(tx.sender);

    if (u128.lt(tx.value, MIN_STAKE_SAT)) {
      throw new Revert(
        "STAKING: Minimum stake is 0.001 tBTC (" + MIN_STAKE_SAT.toString() + " sat)"
      );
    }

    const existing = this._loadStaker(tx.sender);
    if (existing && existing.isActive) {
      // Top-up stake
      existing.stakedAmount = u128.add(existing.stakedAmount, tx.value);
      existing.lastActiveAt = Blockchain.blockTime();
      this._saveStaker(existing);

      Blockchain.emit("StakeIncreased", {
        arbitrator:  tx.sender.toString(),
        addedAmount: tx.value.toString(),
        totalStake:  existing.stakedAmount.toString(),
      });
    } else {
      // Fresh registration
      const record: StakerRecord = {
        address:        tx.sender,
        stakedAmount:   tx.value,
        reputation:     INITIAL_REPUTATION,
        casesHandled:   0,
        casesWon:       0,
        slashCount:     0,
        isActive:       true,
        registeredAt:   Blockchain.blockTime(),
        lastActiveAt:   Blockchain.blockTime(),
        pendingRewards: u128.Zero,
        totalEarned:    u128.Zero,
      };
      this._saveStaker(record);
      this._addToStakerList(tx.sender);

      // Update total staked
      const ts = Blockchain.getStorageU128(TOTAL_STAKED_KEY);
      Blockchain.setStorageU128(TOTAL_STAKED_KEY, u128.add(ts, tx.value));

      Blockchain.emit("ArbitratorRegistered", {
        arbitrator: tx.sender.toString(),
        stake:      tx.value.toString(),
        reputation: INITIAL_REPUTATION.toString(),
        timestamp:  Blockchain.blockTime().toString(),
      });
    }
  }

  /**
   * unstake - Withdraw stake (only if not in active arbitration session)
   */
  unstake(amount: u128, caller: Address): void {
    const staker = this._requireStaker(caller);

    if (!staker.isActive) {
      throw new Revert("STAKING: Not an active staker");
    }

    // Check arbitrator not currently in active session
    const activeSessions = Blockchain.getStorageU64("active_sessions:" + caller.toString());
    if (activeSessions > 0) {
      throw new Revert("STAKING: Cannot unstake while in active arbitration session");
    }

    if (u128.gt(amount, staker.stakedAmount)) {
      throw new Revert("STAKING: Insufficient stake balance");
    }

    staker.stakedAmount = u128.sub(staker.stakedAmount, amount);

    // If below minimum, deactivate
    if (u128.lt(staker.stakedAmount, MIN_STAKE_SAT)) {
      staker.isActive = false;
    }

    this._saveStaker(staker);

    const ts = Blockchain.getStorageU128(TOTAL_STAKED_KEY);
    Blockchain.setStorageU128(TOTAL_STAKED_KEY, u128.sub(ts, amount));

    Blockchain.transferBTC(caller, amount);

    Blockchain.emit("StakeWithdrawn", {
      arbitrator: caller.toString(),
      amount:     amount.toString(),
      remaining:  staker.stakedAmount.toString(),
    });
  }

  /**
   * slashStake - Called by ArbitrationContract for non-participation
   */
  slashStake(arbitrator: Address, slashBps: u64, caller: Address): void {
    this._assertAuthorized(caller);
    const staker = this._requireStaker(arbitrator);

    const slashAmount = u128.div(
      u128.mul(staker.stakedAmount, u128.fromU64(slashBps)),
      u128.fromU64(10_000)
    );

    staker.stakedAmount = u128.sub(staker.stakedAmount, slashAmount);
    staker.slashCount++;

    // Auto-deactivate if below minimum after slash
    if (u128.lt(staker.stakedAmount, MIN_STAKE_SAT)) {
      staker.isActive = false;
    }

    this._saveStaker(staker);

    // Slashed funds go to insurance pool
    const insuranceKey = "insurance_pool";
    const current = Blockchain.getStorageU128(insuranceKey);
    Blockchain.setStorageU128(insuranceKey, u128.add(current, slashAmount));

    Blockchain.emit("StakeSlashed", {
      arbitrator:   arbitrator.toString(),
      slashAmount:  slashAmount.toString(),
      remaining:    staker.stakedAmount.toString(),
      slashCount:   staker.slashCount.toString(),
    });
  }

  /**
   * incrementReputation - Reward active participation
   */
  incrementReputation(arbitrator: Address, points: u64): void {
    this._assertAuthorized(Blockchain.caller());
    const staker = this._requireStaker(arbitrator);
    staker.reputation = Math.min(staker.reputation + points, MAX_REPUTATION);
    staker.casesHandled++;
    staker.lastActiveAt = Blockchain.blockTime();
    this._saveStaker(staker);
  }

  /**
   * decrementReputation - Penalize non-participation
   */
  decrementReputation(arbitrator: Address, points: u64): void {
    this._assertAuthorized(Blockchain.caller());
    const staker = this._requireStaker(arbitrator);
    staker.reputation = staker.reputation > points ? staker.reputation - points : 0;
    this._saveStaker(staker);
  }

  /**
   * distributeRewards - Called by FundingEscrow to distribute staker share
   */
  distributeRewards(totalReward: u128, caller: Address): void {
    this._assertAuthorized(caller);

    const stakers = this._getActiveStakers();
    if (stakers.length === 0) return;

    // Weight by stake * reputation
    let totalWeight = u128.Zero;
    const weights: u128[] = [];

    for (let i = 0; i < stakers.length; i++) {
      const weight = u128.mul(stakers[i].stakedAmount, u128.fromU64(stakers[i].reputation));
      weights.push(weight);
      totalWeight = u128.add(totalWeight, weight);
    }

    // Distribute proportionally
    for (let i = 0; i < stakers.length; i++) {
      if (u128.gt(totalWeight, u128.Zero)) {
        const share = u128.div(u128.mul(totalReward, weights[i]), totalWeight);
        stakers[i].pendingRewards = u128.add(stakers[i].pendingRewards, share);
        stakers[i].totalEarned    = u128.add(stakers[i].totalEarned, share);
        this._saveStaker(stakers[i]);
      }
    }

    Blockchain.emit("RewardsDistributed", {
      totalReward:  totalReward.toString(),
      stakerCount:  stakers.length.toString(),
    });
  }

  /**
   * claimRewards - Staker claims their accumulated rewards
   */
  claimRewards(caller: Address): void {
    const staker = this._requireStaker(caller);
    const rewards = staker.pendingRewards;

    if (u128.eq(rewards, u128.Zero)) {
      throw new Revert("STAKING: No pending rewards");
    }

    staker.pendingRewards = u128.Zero;
    this._saveStaker(staker);

    Blockchain.transferBTC(caller, rewards);

    Blockchain.emit("RewardsClaimed", {
      arbitrator: caller.toString(),
      amount:     rewards.toString(),
    });
  }

  /**
   * hasMinimumStake - Check if arbitrator meets threshold
   */
  hasMinimumStake(arbitrator: Address): boolean {
    const staker = this._loadStaker(arbitrator);
    if (!staker || !staker.isActive) return false;
    return !u128.lt(staker.stakedAmount, MIN_STAKE_SAT);
  }

  /**
   * getStaker - Public read
   */
  getStaker(arbitrator: Address): StakerRecord {
    return this._requireStaker(arbitrator);
  }

  /**
   * getTopArbitrators - Get top N by weight for selection
   */
  getTopArbitrators(n: u8): Address[] {
    const stakers = this._getActiveStakers();

    // Sort by stake * reputation descending
    stakers.sort((a, b) => {
      const wa = u128.mul(a.stakedAmount, u128.fromU64(a.reputation));
      const wb = u128.mul(b.stakedAmount, u128.fromU64(b.reputation));
      if (u128.gt(wa, wb)) return -1;
      if (u128.lt(wa, wb)) return  1;
      return 0;
    });

    const result: Address[] = [];
    const limit = Math.min(n, stakers.length);
    for (let i = 0; i < limit; i++) {
      result.push(stakers[i].address);
    }
    return result;
  }

  /**
   * getTotalStaked - Protocol TVL
   */
  getTotalStaked(): u128 {
    return Blockchain.getStorageU128(TOTAL_STAKED_KEY);
  }

  // ─── Private Helpers ──────────────────────────────────────────────────────

  private _saveStaker(s: StakerRecord): void {
    Blockchain.setStorageString(STAKER_STORE_PREFIX + s.address.toString(), JSON.stringify(s));
  }

  private _loadStaker(addr: Address): StakerRecord | null {
    const raw = Blockchain.getStorageString(STAKER_STORE_PREFIX + addr.toString());
    return raw ? JSON.parse<StakerRecord>(raw) : null;
  }

  private _requireStaker(addr: Address): StakerRecord {
    const s = this._loadStaker(addr);
    if (!s) throw new Revert("STAKING: Address is not a registered staker");
    return s;
  }

  private _addToStakerList(addr: Address): void {
    const raw  = Blockchain.getStorageString(STAKER_LIST_KEY) || "[]";
    const list = JSON.parse<string[]>(raw);
    list.push(addr.toString());
    Blockchain.setStorageString(STAKER_LIST_KEY, JSON.stringify(list));
  }

  private _getActiveStakers(): StakerRecord[] {
    const raw  = Blockchain.getStorageString(STAKER_LIST_KEY) || "[]";
    const list = JSON.parse<string[]>(raw);
    const result: StakerRecord[] = [];
    for (let i = 0; i < list.length; i++) {
      const s = this._loadStaker(Address.fromString(list[i]));
      if (s && s.isActive) result.push(s);
    }
    return result;
  }

  private _enforceAntiBot(sender: Address): void {
    const key  = "antibot_stake:" + sender.toString();
    const last = Blockchain.getStorageU64(key);
    const now  = Blockchain.blockTime();
    if (last > 0 && now - last < 5) {
      throw new Revert("STAKING: Anti-bot delay — wait 5 seconds");
    }
    Blockchain.setStorageU64(key, now);
  }

  private _assertAuthorized(caller: Address): void {
    if (!Blockchain.getAuthorizedContracts().includes(caller)) {
      throw new Revert("STAKING: Unauthorized");
    }
  }
}
