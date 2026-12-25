// Runs one full purchase on BSC testnet: BSC_TESTNET_PRIVATE_KEY=0x... node scripts/bsc-e2e.mjs <market address>
import { ZamaSDK } from '@zama-fhe/sdk';
import { bscTestnet as zamaBsc } from '@zama-fhe/sdk/chains';
import { node } from '@zama-fhe/sdk/node';
import { createConfig } from '@zama-fhe/sdk/viem';
import {
  createPublicClient,
  createWalletClient,
  encodeAbiParameters,
  http,
  parseAbi,
  parseAbiParameters,
  parseEther,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { bscTestnet } from 'viem/chains';

const MARKET = process.argv[2];
const TOKEN = '0xbD875FBC6048461f703691793049Da082CeF9e78';
const UNDERLYING = '0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC';
const transport = http('https://bsc-testnet.bnbchain.org');
const publicClient = createPublicClient({ chain: bscTestnet, transport });
const abi = parseAbi([
  'struct Request { address buyer; address arbiter; address winner; uint40 quoteDeadline; uint40 deliveryWindow; uint40 reviewWindow; uint40 stepDeadline; uint8 status; bytes32 budget; bytes32 bestPrice; bytes32 bestIndex; string title; string details; string deliveryNote; }',
  'function requestCount() view returns (uint256)',
  'function getRequest(uint256) view returns (Request)',
  'function submitQuote(uint256, bytes32, bytes)',
  'function requestReveal(uint256)',
  'function award(uint256, uint8, bytes)',
  'function markDelivered(uint256, string)',
  'function release(uint256)',
  'function mint(address, uint256)',
  'function approve(address, uint256) returns (bool)',
  'function wrap(address, uint256) returns (bytes32)',
  'function confidentialBalanceOf(address) view returns (bytes32)',
  'function confidentialTransferAndCall(address, bytes32, bytes, bytes) returns (bytes32)',
]);

function user(name, key = generatePrivateKey()) {
  const account = privateKeyToAccount(key);
  const walletClient = createWalletClient({ account, chain: bscTestnet, transport });
  const sdk = new ZamaSDK(
    createConfig({ chains: [zamaBsc], publicClient, walletClient, relayers: { [zamaBsc.id]: node() } }),
  );
  const confirm = async (label, hash) => {
    const { status } = await publicClient.waitForTransactionReceipt({ hash });
    if (status !== 'success') throw new Error(label + ' failed: ' + hash);
    console.log(name + ': ' + label + ' ' + hash);
  };
  return {
    address: account.address,
    sdk,
    pay: async (to, value) => confirm('send gas', await walletClient.sendTransaction({ to, value })),
    write: async (address, functionName, args) => {
      const { request } = await publicClient.simulateContract({ account, address, abi, functionName, args });
      await confirm(functionName, await walletClient.writeContract(request));
    },
    encrypt: async (contractAddress, value) => {
      const out = await sdk.encrypt({
        values: [{ value, type: 'euint64' }],
        contractAddress,
        userAddress: account.address,
      });
      return [out.encryptedValues[0], out.inputProof];
    },
    decrypt: async (contractAddress, encryptedValue) =>
      (await sdk.decryption.decryptValues([{ encryptedValue, contractAddress }]))[encryptedValue],
  };
}
const read = (address, functionName, args = []) => publicClient.readContract({ address, abi, functionName, args });

const buyer = user('buyer', process.env.BSC_TESTNET_PRIVATE_KEY);
const suppliers = [user('supplier A'), user('supplier B')];
const arbiter = privateKeyToAccount(generatePrivateKey()).address;

for (const s of suppliers) await buyer.pay(s.address, parseEther('0.003'));
await buyer.write(UNDERLYING, 'mint', [buyer.address, 1_000_000_000n]);
await buyer.write(UNDERLYING, 'approve', [TOKEN, 1_000_000_000n]);
await buyer.write(TOKEN, 'wrap', [buyer.address, 1_000_000_000n]);

const budget = await buyer.encrypt(TOKEN, 500_000_000n);
const { timestamp } = await publicClient.getBlock();
const terms = encodeAbiParameters(parseAbiParameters('(address, uint40, uint40, uint40, string, string)'), [
  [
    arbiter,
    Number(timestamp) + 150,
    86_400,
    86_400,
    'Logo for a developer tool',
    'SVG and PNG files, light and dark versions.',
  ],
]);
await buyer.write(TOKEN, 'confidentialTransferAndCall', [MARKET, ...budget, terms]);
const id = await read(MARKET, 'requestCount');

await suppliers[0].write(MARKET, 'submitQuote', [id, ...(await suppliers[0].encrypt(MARKET, 420_000_000n))]);
await suppliers[1].write(MARKET, 'submitQuote', [id, ...(await suppliers[1].encrypt(MARKET, 310_500_000n))]);

const { quoteDeadline, bestIndex } = await read(MARKET, 'getRequest', [id]);
while ((await publicClient.getBlock()).timestamp <= BigInt(quoteDeadline))
  await new Promise((r) => setTimeout(r, 3000));
await buyer.write(MARKET, 'requestReveal', [id]);
const reveal = await buyer.sdk.decryption.decryptPublicValues([bestIndex]);
const winner = Number(reveal.clearValues[bestIndex]);
if (winner !== 2) throw new Error('Expected supplier 2 to win, got ' + winner);
await buyer.write(MARKET, 'award', [id, winner, reveal.decryptionProof]);
await suppliers[1].write(MARKET, 'markDelivered', [id, 'https://example.com/logo']);
await buyer.write(MARKET, 'release', [id]);

const paid = await suppliers[1].decrypt(TOKEN, await read(TOKEN, 'confidentialBalanceOf', [suppliers[1].address]));
if (paid !== 310_500_000n) throw new Error('Unexpected payment: ' + paid);
console.log('Request ' + id + ': supplier B was paid 310.5 cUSDC');
process.exit(0);
