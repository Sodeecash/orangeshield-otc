/**
 * OrangeShield OTC — OP_NET RPC Client
 * Mock + Real integration layer
 *
 * Handles:
 *   - Wallet connection (OP_NET testnet)
 *   - Contract method calls
 *   - Event subscriptions
 *   - Graceful fallback to mock RPC
 */

// ─── Types ────────────────────────────────────────────────────────────────────

export interface WalletState {
  connected: boolean;
  address:   string | null;
  network:   "testnet" | "mainnet" | null;
  balance:   bigint; // satoshis
  publicKey: string | null;
}

export interface ContractCallResult {
  success: boolean;
  txId:    string | null;
  data:    unknown;
  error:   string | null;
}

export interface EscrowData {
  escrowId:       string;
  buyer:          string;
  seller:         string;
  arbitrators:    string[];
  totalAmount:    bigint;
  status:         number;
  createdAt:      number;
  milestoneCount: number;
  description:    string;
}

export interface StakerData {
  address:        string;
  stakedAmount:   bigint;
  reputation:     number;
  casesHandled:   number;
  isActive:       boolean;
  pendingRewards: bigint;
}

// ─── Contract Addresses (Testnet) ────────────────────────────────────────────
export const CONTRACT_ADDRESSES = {
  testnet: {
    core:        "tb1qorangeshield_core_testnet_placeholder",
    funding:     "tb1qorangeshield_funding_testnet_placeholder",
    milestone:   "tb1qorangeshield_milestone_testnet_placeholder",
    dispute:     "tb1qorangeshield_dispute_testnet_placeholder",
    arbitration: "tb1qorangeshield_arbitration_testnet_placeholder",
    refund:      "tb1qorangeshield_refund_testnet_placeholder",
    staking:     "tb1qorangeshield_staking_testnet_placeholder",
    multisig:    "tb1qorangeshield_multisig_testnet_placeholder",
  },
  mainnet: {
    // Populated on mainnet deployment
    core:        "",
    funding:     "",
    milestone:   "",
    dispute:     "",
    arbitration: "",
    refund:      "",
    staking:     "",
    multisig:    "",
  },
};

// ─── OP_NET RPC Client ────────────────────────────────────────────────────────
export class OPNetRPC {
  private useMock: boolean;
  private rpcUrl:  string;

  constructor() {
    this.rpcUrl  = "https://testnet.opnet.org/rpc";
    this.useMock = true; // Switch to false when OP_NET testnet is live
  }

  // ── Wallet Connection ────────────────────────────────────────────────────

  async connectWallet(): Promise<WalletState> {
    if (this.useMock) return this._mockConnectWallet();

    try {
      // Real OP_NET wallet connection via window.opnet or UniSat/Xverse
      if (typeof window === "undefined") throw new Error("Browser required");

      // Try OP_NET native provider first
      const provider =
        (window as any).opnet ||
        (window as any).unisat ||
        (window as any).XverseProviders?.BitcoinProvider;

      if (!provider) {
        throw new Error(
          "No Bitcoin wallet detected. Please install UniSat or Xverse."
        );
      }

      const accounts = await provider.requestAccounts();
      if (!accounts || accounts.length === 0) {
        throw new Error("No accounts returned from wallet");
      }

      const address   = accounts[0];
      const publicKey = await provider.getPublicKey?.() || null;
      const network   = await this._detectNetwork(provider);
      const balance   = await this._getBalance(address);

      return { connected: true, address, network, balance, publicKey };
    } catch (err: any) {
      console.error("[OPNetRPC] connectWallet error:", err);
      return {
        connected: false,
        address:   null,
        network:   null,
        balance:   0n,
        publicKey: null,
      };
    }
  }

  async disconnectWallet(): Promise<void> {
    // OP_NET wallets do not have a formal disconnect, clear state only
    return Promise.resolve();
  }

  // ── Contract Calls ────────────────────────────────────────────────────────

  async createEscrow(params: {
    buyer:          string;
    seller:         string;
    arbitrators:    string[];
    totalAmount:    bigint;
    milestones:     number;
    description:    string;
    ipfsHash?:      string;
  }): Promise<ContractCallResult> {
    if (this.useMock) return this._mockCreateEscrow(params);
    return this._callContract("core", "createEscrow", params);
  }

  async depositFunds(escrowId: string, amount: bigint): Promise<ContractCallResult> {
    if (this.useMock) return this._mockDepositFunds(escrowId, amount);
    return this._callContract("funding", "depositFunds", { escrowId, amount });
  }

  async approveMilestone(escrowId: string, milestoneIndex: number): Promise<ContractCallResult> {
    if (this.useMock) return this._mockGenericTx("approveMilestone");
    return this._callContract("milestone", "approveMilestone", { escrowId, milestoneIndex });
  }

  async submitMilestone(escrowId: string, milestoneIndex: number): Promise<ContractCallResult> {
    if (this.useMock) return this._mockGenericTx("submitMilestone");
    return this._callContract("milestone", "submitMilestone", { escrowId, milestoneIndex });
  }

  async initiateDispute(params: {
    escrowId:         string;
    reason:           number;
    evidenceIpfsHash: string;
  }): Promise<ContractCallResult> {
    if (this.useMock) return this._mockGenericTx("initiateDispute");
    return this._callContract("dispute", "initiateDispute", params);
  }

  async castVote(sessionId: string, vote: number): Promise<ContractCallResult> {
    if (this.useMock) return this._mockGenericTx("castVote");
    return this._callContract("arbitration", "castVote", { sessionId, vote });
  }

  async registerAndStake(amount: bigint): Promise<ContractCallResult> {
    if (this.useMock) return this._mockGenericTx("registerAndStake");
    return this._callContract("staking", "registerAndStake", { amount });
  }

  async claimRewards(): Promise<ContractCallResult> {
    if (this.useMock) return this._mockGenericTx("claimRewards");
    return this._callContract("staking", "claimRewards", {});
  }

  // ── Read Methods ──────────────────────────────────────────────────────────

  async getEscrow(escrowId: string): Promise<EscrowData | null> {
    if (this.useMock) return this._mockGetEscrow(escrowId);
    const result = await this._callContract("core", "getEscrow", { escrowId });
    return result.success ? (result.data as EscrowData) : null;
  }

  async getStaker(address: string): Promise<StakerData | null> {
    if (this.useMock) return this._mockGetStaker(address);
    const result = await this._callContract("staking", "getStaker", { address });
    return result.success ? (result.data as StakerData) : null;
  }

  async getPoolBalances(): Promise<{ treasury: bigint; insurance: bigint; stakers: bigint }> {
    if (this.useMock) {
      return {
        treasury:  BigInt(Math.floor(Math.random() * 5_000_000) + 1_000_000),
        insurance: BigInt(Math.floor(Math.random() * 2_000_000) + 500_000),
        stakers:   BigInt(Math.floor(Math.random() * 3_000_000) + 800_000),
      };
    }
    const result = await this._callContract("funding", "getPoolBalances", {});
    return result.data as any;
  }

  async getTopArbitrators(n: number = 10): Promise<StakerData[]> {
    if (this.useMock) return MOCK_ARBITRATORS.slice(0, n);
    const result = await this._callContract("staking", "getTopArbitrators", { n });
    return result.success ? (result.data as StakerData[]) : [];
  }

  async getAllUserEscrows(address: string): Promise<EscrowData[]> {
    if (this.useMock) return MOCK_ESCROWS.filter(
      e => e.buyer === address || e.seller === address
    );
    const result = await this._callContract("core", "getUserEscrows", { address });
    return result.success ? (result.data as EscrowData[]) : [];
  }

  // ── Internal ──────────────────────────────────────────────────────────────

  private async _callContract(
    contractKey: string,
    method: string,
    params: Record<string, unknown>
  ): Promise<ContractCallResult> {
    const address = CONTRACT_ADDRESSES.testnet[contractKey as keyof typeof CONTRACT_ADDRESSES.testnet];
    try {
      const resp = await fetch(this.rpcUrl, {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id:      Date.now(),
          method:  "contract_call",
          params: {
            contract: address,
            method,
            args: params,
          },
        }),
      });
      const json = await resp.json();
      if (json.error) {
        return { success: false, txId: null, data: null, error: json.error.message };
      }
      return { success: true, txId: json.result?.txId || null, data: json.result, error: null };
    } catch (err: any) {
      return { success: false, txId: null, data: null, error: err.message };
    }
  }

  private async _detectNetwork(provider: any): Promise<"testnet" | "mainnet"> {
    try {
      const network = await provider.getNetwork?.();
      return network?.isTestnet ? "testnet" : "mainnet";
    } catch {
      return "testnet";
    }
  }

  private async _getBalance(address: string): Promise<bigint> {
    try {
      const resp = await fetch(
        `https://mempool.space/testnet/api/address/${address}`
      );
      const data = await resp.json();
      return BigInt(
        (data.chain_stats?.funded_txo_sum ?? 0) -
        (data.chain_stats?.spent_txo_sum  ?? 0)
      );
    } catch {
      return 0n;
    }
  }

  // ─── Mock Implementations ─────────────────────────────────────────────────

  private async _mockConnectWallet(): Promise<WalletState> {
    await this._delay(800);
    return {
      connected: true,
      address:   "tb1qmock7e5st3abc123orangeshield4xdef56",
      network:   "testnet",
      balance:   BigInt(50_000_000), // 0.5 tBTC
      publicKey: "02mock_public_key_hex_placeholder",
    };
  }

  private async _mockCreateEscrow(params: any): Promise<ContractCallResult> {
    await this._delay(1200);
    const id = "ESC-" + Math.random().toString(36).slice(2, 10).toUpperCase();
    MOCK_ESCROWS.push({
      escrowId:       id,
      buyer:          params.buyer,
      seller:         params.seller,
      arbitrators:    params.arbitrators,
      totalAmount:    params.totalAmount,
      status:         0,
      createdAt:      Date.now(),
      milestoneCount: params.milestones,
      description:    params.description,
    });
    return { success: true, txId: "mock_tx_" + id, data: { escrowId: id }, error: null };
  }

  private async _mockDepositFunds(escrowId: string, amount: bigint): Promise<ContractCallResult> {
    await this._delay(1000);
    const escrow = MOCK_ESCROWS.find(e => e.escrowId === escrowId);
    if (escrow) escrow.status = 1; // FUNDED
    return {
      success: true,
      txId:    "mock_fund_tx_" + Date.now(),
      data:    { escrowId, amount: amount.toString() },
      error:   null,
    };
  }

  private async _mockGetEscrow(escrowId: string): Promise<EscrowData | null> {
    await this._delay(300);
    return MOCK_ESCROWS.find(e => e.escrowId === escrowId) || MOCK_ESCROWS[0] || null;
  }

  private async _mockGetStaker(address: string): Promise<StakerData | null> {
    await this._delay(300);
    return MOCK_ARBITRATORS.find(a => a.address === address) || null;
  }

  private async _mockGenericTx(method: string): Promise<ContractCallResult> {
    await this._delay(900);
    return {
      success: true,
      txId:    `mock_${method}_tx_${Date.now()}`,
      data:    {},
      error:   null,
    };
  }

  private _delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}

// ─── Mock Data ────────────────────────────────────────────────────────────────

export const MOCK_ESCROWS: EscrowData[] = [
  {
    escrowId:       "ESC-A1B2C3D4",
    buyer:          "tb1qmock7e5st3abc123orangeshield4xdef56",
    seller:         "tb1qseller9876543210abcdef1234567890xy",
    arbitrators:    [
      "tb1qarb1_0000000000000000000000000000000",
      "tb1qarb2_0000000000000000000000000000000",
      "tb1qarb3_0000000000000000000000000000000",
      "tb1qarb4_0000000000000000000000000000000",
      "tb1qarb5_0000000000000000000000000000000",
    ],
    totalAmount:    BigInt(5_000_000),
    status:         2, // IN_PROGRESS
    createdAt:      Date.now() - 86400 * 2 * 1000,
    milestoneCount: 3,
    description:    "Software development contract — Bitcoin wallet integration",
  },
  {
    escrowId:       "ESC-E5F6G7H8",
    buyer:          "tb1qbuyer2_abcdef1234567890abcdef1234",
    seller:         "tb1qmock7e5st3abc123orangeshield4xdef56",
    arbitrators:    [
      "tb1qarb1_0000000000000000000000000000000",
      "tb1qarb2_0000000000000000000000000000000",
      "tb1qarb3_0000000000000000000000000000000",
      "tb1qarb4_0000000000000000000000000000000",
      "tb1qarb5_0000000000000000000000000000000",
    ],
    totalAmount:    BigInt(10_000_000),
    status:         3, // DISPUTED
    createdAt:      Date.now() - 86400 * 5 * 1000,
    milestoneCount: 5,
    description:    "NFT collection artwork — 100 unique designs",
  },
];

export const MOCK_ARBITRATORS: StakerData[] = [
  { address: "tb1qarb1_0000000000000000000000000000000", stakedAmount: BigInt(5_000_000), reputation: 9500, casesHandled: 48, isActive: true, pendingRewards: BigInt(120_000) },
  { address: "tb1qarb2_0000000000000000000000000000000", stakedAmount: BigInt(3_200_000), reputation: 8800, casesHandled: 32, isActive: true, pendingRewards: BigInt(85_000) },
  { address: "tb1qarb3_0000000000000000000000000000000", stakedAmount: BigInt(2_000_000), reputation: 7200, casesHandled: 21, isActive: true, pendingRewards: BigInt(44_000) },
  { address: "tb1qarb4_0000000000000000000000000000000", stakedAmount: BigInt(1_500_000), reputation: 6100, casesHandled: 14, isActive: true, pendingRewards: BigInt(22_000) },
  { address: "tb1qarb5_0000000000000000000000000000000", stakedAmount: BigInt(1_000_000), reputation: 4500, casesHandled:  9, isActive: true, pendingRewards: BigInt(10_000) },
];

// ─── Singleton export ─────────────────────────────────────────────────────────
export const rpc = new OPNetRPC();
