# SealedQuote

Buy services with sealed quotes on BNB Smart Chain. The buyer's budget, every supplier's price and the final payment stay
encrypted onchain, using the [Zama Confidential Blockchain Protocol](https://docs.zama.org/protocol).

On a public chain, suppliers can read a normal buyer's budget and each other's prices, so they quote just under them.
SealedQuote removes that information without asking anyone to trust an operator.

## How it works

1. The buyer locks an encrypted budget in cUSDC and sets a quote deadline, a delivery window, a review window and an
   arbiter. Funding and publishing happen in one ERC-7984 `confidentialTransferAndCall`.
2. Up to 32 suppliers each submit one encrypted price. The contract keeps the lowest price that is above zero and within
   budget. The earliest quote wins a tie. Nobody learns whether a new quote took the lead.
3. After the deadline, anyone can reveal the winner. Only the winner's position in the list is decrypted, and
   `FHE.checkSignatures` verifies that decryption onchain.
4. The winner delivers. The buyer accepts, and the contract pays the encrypted price and returns the encrypted remainder.

| If this happens                             | Result                                             |
| ------------------------------------------- | -------------------------------------------------- |
| No quote fits the budget                    | The buyer gets the whole budget back               |
| Nobody proves the winner within 7 days      | The buyer can reclaim the budget                   |
| The supplier misses the delivery deadline   | The buyer can reclaim the budget                   |
| The buyer is silent for the review window   | Anyone can release the payment                     |
| The buyer disputes the delivery             | The arbiter pays the supplier or refunds the buyer |
| The arbiter misses the 30-day dispute limit | The price is split equally                         |

## What is private

| Data                                        | Who can read it            |
| ------------------------------------------- | -------------------------- |
| Budget                                      | Buyer                      |
| A quote                                     | The supplier who sent it   |
| Winning price                               | Buyer and winning supplier |
| Addresses, scope, deadlines, number of bids | Everyone                   |
| Winning supplier's address                  | Everyone, after the reveal |

## Live on BSC testnet

- Contract: [`0x70E310DE1A15d3759d6A0B0088af037E4e3dE731`](https://testnet.bscscan.com/address/0x70E310DE1A15d3759d6A0B0088af037E4e3dE731)
- Payment token: Zama's test cUSDC, [`0xbD875FBC6048461f703691793049Da082CeF9e78`](https://testnet.bscscan.com/address/0xbD875FBC6048461f703691793049Da082CeF9e78)
- A complete purchase on testnet: [publish](https://testnet.bscscan.com/tx/0x45ec85cf679871c087118b7152ad5c2cbc25f0302f70f78a6e3c87f75be22e0b),
  [quote A](https://testnet.bscscan.com/tx/0x7c7e4a979dfbb5f4b951a0aa96fcdeb0ec856c75eb72b9d25a8d74cdc44c1fe8),
  [quote B](https://testnet.bscscan.com/tx/0xa751766bd9642c4b230147aced1f225a843a494498217fd0e9f2f4dd8e13f723),
  [reveal](https://testnet.bscscan.com/tx/0x47f3b340baa30aa0dd219a3602b200fc7c6d3e6e60113712c61d070a09b7b2ad),
  [award](https://testnet.bscscan.com/tx/0x63fb39c3d720e2c4a69ff36eb15662f8a5685e008d1d3a73c97b5f7b7f19f712),
  [pay](https://testnet.bscscan.com/tx/0x6f8176fa9e915f7d301cc0dfd47933f4e84a5ec25f7cbc6bf6ba19a3ab12f596)

## Run it locally

Requires Node.js 22.23.4 or later.

```bash
npm ci
npm test
npm run chain              # keep running
npm run deploy:localhost   # in a second terminal

cd web
npm ci
cp .env.example .env.local # set the two addresses printed by deploy:localhost
npm run dev
```

Local mode has built-in buyer, arbiter and supplier accounts, so it needs no wallet.

## Deploy to BSC testnet

```bash
export BSC_TESTNET_RPC_URL=https://bsc-testnet.bnbchain.org
export BSC_TESTNET_PRIVATE_KEY=0x... # testnet-only key holding tBNB
npm run deploy:bsc

cd web
node scripts/bsc-e2e.mjs <MARKET_ADDRESS> # one full purchase with real encryption, about 4 minutes
VITE_NETWORK=bsc VITE_MARKET_ADDRESS=<MARKET_ADDRESS> npm run build
```

## Limits

- This is an unaudited testnet prototype. Do not use it with real funds.
- The buyer picks the arbiter, so suppliers should check that address before quoting.
- If the buyer's balance is below the budget, the confidential transfer moves zero and no quote can win. Suppliers cannot
  see this before the reveal.
- A supplier can quote from several addresses. Quotes are not tied to an identity.

## License

[BSD-3-Clause-Clear](LICENSE). Built from Zama's [FHEVM Hardhat template](https://github.com/zama-ai/fhevm-hardhat-template).
