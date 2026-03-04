# 🟠 OrangeShield OTC

**The first Bitcoin L1 OTC Escrow protocol powered by OP_NET execution.**

> Milestone-based escrow · 3-of-5 multi-sig arbitration · Arbitrator staking · Insurance pool · Anti-bot protection

[![License: MIT](https://img.shields.io/badge/License-MIT-orange.svg)](LICENSE)
[![Network: OP_NET Testnet](https://img.shields.io/badge/Network-OP__NET%20Testnet-blue.svg)]()
[![Language: TypeScript](https://img.shields.io/badge/Language-TypeScript-blue.svg)]()

---

## Overview

OrangeShield OTC is a decentralized, non-custodial OTC escrow protocol running on Bitcoin L1 via OP_NET smart contract execution. It enables trustless peer-to-peer trading with milestone-based payment releases, a 3-of-5 arbitration system, and full on-chain enforcement.

---

## Architecture

### Smart Contract Modules (Micro-contract Design)

| Contract | File | Responsibility |
|---|---|---|
| **CoreEscrow** | `contracts/core/CoreEscrow.ts` | Create escrows, assign parties & arbitrators, generate IDs |
| **FundingEscrow** | `contracts/funding/FundingEscrow.ts` | Accept tBTC deposits, lock funds, distribute protocol fees |
| **MilestoneEscrow** | `contracts/milestone/MilestoneEscrow.ts` | Define stages, approve milestones, trigger partial releases |
| **DisputeEscrow** | `contracts/dispute/DisputeEscrow.ts` | Initiate disputes, freeze escrows, escalate to arbitration |
| **ArbitrationContract** | `contracts/arbitration/ArbitrationContract.ts` | 3-of-5 voting, anti-double-vote, finalize results |
| **RefundEscrow** | `contracts/refund/RefundEscrow.ts` | Full/partial refunds, timeout auto-refund, mutual cancel |
| **StakingContract** | `contracts/staking/StakingContract.ts` | Arbitrator registration, stake/slash, reputation scoring |
| **MultiSigExecution** | `contracts/multisig/MultiSigExecution.ts` | Execute payouts from finalized arbitration — non-bypassable |

### Contract Interaction Flow

```
User → CoreEscrow (createEscrow)
     → FundingEscrow (depositFunds)
     → MilestoneEscrow (initMilestones → submitMilestone → approveMilestone)
     → DisputeEscrow (initiateDispute) [if needed]
       → ArbitrationContract (openArbitration → castVote × 3/5)
         → MultiSigExecution (executeArbitrationResult)
           → FundingEscrow (releaseFunds to buyer/seller/split)
```

---

## Token Economics

### Protocol Fee: 2%

| Pool | Share | Purpose |
|---|---|---|
| Treasury | 50% | Emergency fund, protocol growth |
| Staker Rewards | 30% | Distributed proportionally by stake × reputation |
| Insurance Pool | 20% | Activated if arbitrators fail to perform |

### Arbitrator Staking

- **Minimum stake**: 0.001 tBTC (100,000 sat)
- **Slashing**: 10% of stake for non-participation in assigned sessions
- **Reputation**: 0–10,000 score; affects arbitrator selection weighting
- **Rewards**: Proportional share of 30% staker fee pool

---

## Escrow Lifecycle

```
CREATED → FUNDED → IN_PROGRESS → RESOLVED
                              ↘ DISPUTED → RESOLVED
                              ↘ CANCELLED (mutual)
                              ↘ REFUNDED (timeout/arbitration)
```

---

## Anti-Bot Protection

1. **5-second delay** enforced on all state-changing actions via block timestamp comparison
2. **Transaction nonce tracking** per-address to prevent rapid spam
3. **Per-contract cooldown** stored on-chain: `antibot:{address}` key
4. **Double-execution prevention** on MultiSig via one-time nonce per escrow

---

## Frontend

### Pages
| Route | Description |
|---|---|
| `/` (Dashboard) | Portfolio overview, active escrows, activity feed |
| `/create-escrow` | Deploy new escrow with milestone configuration |
| `/escrow/:id` | Escrow detail, milestone management, dispute actions |
| `/arbitration` | Vote on active disputes as an arbitrator |
| `/staking` | Stake tBTC, manage profile, leaderboard |
| `/treasury` | Protocol pool balances and fee distribution |
| `/analytics` | On-chain charts, top arbitrators |

### Features
- 🎨 Animated Bitcoin matrix background
- 🔊 Sound effects (milestone approval, vote submission, escrow completion)
- 🌐 English / Ukrainian language toggle
- 🔐 Wallet gate — connection required before any interaction
- 📊 Live charts (Chart.js)
- ⚡ Anti-bot countdown visualized per action
- 🏛 Protocol parameter display

### Wallet Integration
Supports:
- **UniSat** wallet (primary)
- **Xverse** Bitcoin wallet
- **OP_NET native provider** (when available)

---

## Project Structure

```
orangeshield-otc/
├── contracts/
│   ├── core/          CoreEscrow.ts
│   ├── funding/       FundingEscrow.ts
│   ├── milestone/     MilestoneEscrow.ts
│   ├── dispute/       DisputeEscrow.ts
│   ├── arbitration/   ArbitrationContract.ts
│   ├── refund/        RefundEscrow.ts
│   ├── staking/       StakingContract.ts
│   └── multisig/      MultiSigExecution.ts
├── frontend/
│   └── src/
│       ├── index.html        Full SPA frontend
│       ├── lib/
│       │   └── rpc.ts        OP_NET RPC client + mock
│       └── i18n/
│           └── translations.ts   EN + UK translations
├── scripts/
│   └── deploy.ts
├── docs/
└── README.md
```

---

## Deployment

### Local Development
```bash
# Clone and open the frontend
git clone https://github.com/your-org/orangeshield-otc
cd orangeshield-otc/frontend/src
# Open index.html directly in browser, or serve:
npx serve .
```

### Vercel Deployment

1. Connect GitHub repo to Vercel
2. Set **Root Directory** to `frontend/src`
3. Set **Output Directory** to `.` (static)
4. Set **Build Command** to `echo "Static build"` (no build needed)
5. Deploy

Or use the CLI:
```bash
cd frontend/src
npx vercel --prod
```

**Environment variables** (for mainnet switch):
```env
VITE_NETWORK=testnet          # or mainnet
VITE_CORE_CONTRACT=tb1q...
VITE_FUNDING_CONTRACT=tb1q...
VITE_MOCK_RPC=false           # set true for mock mode
```

### OP_NET Contract Deployment

```bash
# Install OP_NET CLI
npm install -g @btc-vision/opnet-cli

# Compile contracts (AssemblyScript)
opnet compile ./contracts

# Deploy to testnet
opnet deploy \
  --network testnet \
  --wallet <your-wallet-path> \
  --contract ./contracts/core/CoreEscrow.ts \
  --contract ./contracts/funding/FundingEscrow.ts \
  --contract ./contracts/milestone/MilestoneEscrow.ts \
  --contract ./contracts/dispute/DisputeEscrow.ts \
  --contract ./contracts/arbitration/ArbitrationContract.ts \
  --contract ./contracts/refund/RefundEscrow.ts \
  --contract ./contracts/staking/StakingContract.ts \
  --contract ./contracts/multisig/MultiSigExecution.ts

# Register authorized contract addresses (cross-contract calls)
opnet tx authorize \
  --core <CORE_ADDRESS> \
  --contracts <FUNDING_ADDR>,<MILESTONE_ADDR>,<DISPUTE_ADDR>,<ARBITRATION_ADDR>,<REFUND_ADDR>,<MULTISIG_ADDR>
```

Update `frontend/src/lib/rpc.ts` → `CONTRACT_ADDRESSES.testnet` with deployed addresses, then set `this.useMock = false`.

---

## Mainnet Migration

To switch from testnet to mainnet:

1. Set `CONTRACT_ADDRESSES.mainnet` in `rpc.ts`
2. Change `this.rpcUrl` to `https://mainnet.opnet.org/rpc`
3. Set `this.useMock = false`
4. Update the `.testnet-badge` in nav to reflect mainnet
5. Re-run `opnet deploy --network mainnet`

---

## Security Notes

- `MultiSigExecution` can only be called by the registered `ArbitrationContract` — verified by address tag
- Replay protection on all settlement executions via one-time nonce per escrow
- Arbitrators are slashed for non-participation; malicious arbitrators can be removed by governance
- Insurance pool is a fallback if the arbitration system is compromised
- All escrow funds are locked in the `FundingEscrow` contract — no admin withdrawal function

---

## License

MIT License — see [LICENSE](LICENSE)

---

*OrangeShield OTC — Trustless Bitcoin trades, powered by OP_NET.*
