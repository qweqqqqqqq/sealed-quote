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

- Contract: [`0x4CF4D887A5AD5b4Dadf48Cd9B0493271dABDcD4b`](https://testnet.bscscan.com/address/0x4CF4D887A5AD5b4Dadf48Cd9B0493271dABDcD4b)
- Payment token: Zama's test cUSDC, [`0xbD875FBC6048461f703691793049Da082CeF9e78`](https://testnet.bscscan.com/address/0xbD875FBC6048461f703691793049Da082CeF9e78)
- A complete purchase on testnet: [publish](https://testnet.bscscan.com/tx/0xf0182e6c543b6b28f9c1abdc38427fa18d86db9d0b3d960c2ffb2d9561561cb2),
  [quote A](https://testnet.bscscan.com/tx/0x1a258f82816de98c7a21220f6189f13126fb70c68fd44508a9657564166d95a5),
  [quote B](https://testnet.bscscan.com/tx/0x24fe731a73d0a229674be4cecb8b923ce5740f8e3de11ee661e44092bce74830),
  [reveal](https://testnet.bscscan.com/tx/0xbe257420bc7ecc1944040d6196529d1963f644b0e6b12a576e672475b2484680),
  [award](https://testnet.bscscan.com/tx/0x221ddfa2a9ac73afea232d0ddeba2b903803cd52b43c575cb7e537cba1b82777),
  [pay](https://testnet.bscscan.com/tx/0x8d9c91e115730e50794c912c362106e93b3f34f80a25679d85c872a19924c14f)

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
