import { cleartext } from '@zama-fhe/sdk/cleartext';
import { bscTestnet as zamaBsc, hardhat as zamaHardhat } from '@zama-fhe/sdk/chains';
import { ZamaSDK } from '@zama-fhe/sdk';
import { createConfig } from '@zama-fhe/sdk/viem';
import { web } from '@zama-fhe/sdk/web';
import {
  createPublicClient,
  createWalletClient,
  custom,
  encodeAbiParameters,
  http,
  parseAbi,
  type Address,
  type EIP1193Provider,
  type Hex,
} from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import { bscTestnet, hardhat } from 'viem/chains';

declare global {
  interface Window {
    ethereum?: EIP1193Provider;
  }
}

export const isLocal = import.meta.env.VITE_NETWORK !== 'bsc';
export const chain = isLocal ? hardhat : bscTestnet;
export const MARKET = import.meta.env.VITE_MARKET_ADDRESS as Address;
export const TOKEN = (
  isLocal ? import.meta.env.VITE_TOKEN_ADDRESS : '0xbD875FBC6048461f703691793049Da082CeF9e78'
) as Address;
export const UNDERLYING: Address = '0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC';
// The Hardhat plugin deploys its mock verifiers with a different signing domain from the SDK preset.
const zamaLocal = {
  ...zamaHardhat,
  gatewayChainId: 100733346448153,
  verifyingContractAddressInputVerification: '0x6189F6c0c3E40B4a3c72ec86262295D78d845297',
  verifyingContractAddressDecryption: '0xEaaA2FC6BC259dF015Aa7Dc8e59e0B67df622721',
} as const;
const RPC = isLocal ? 'http://127.0.0.1:8545' : 'https://bsc-testnet.bnbchain.org';

export const marketAbi = parseAbi([
  'struct Request { address buyer; address arbiter; address winner; uint40 quoteDeadline; uint40 deliveryWindow; uint40 reviewWindow; uint40 stepDeadline; uint8 status; bytes32 budget; bytes32 bestPrice; bytes32 bestIndex; string title; string details; string deliveryNote; }',
  'function requestCount() view returns (uint256)',
  'function getRequest(uint256 id) view returns (Request)',
  'function getSuppliers(uint256 id) view returns (address[])',
  'function getQuote(uint256 id, address supplier) view returns (bytes32)',
  'function submitQuote(uint256 id, bytes32 encryptedPrice, bytes inputProof)',
  'function requestReveal(uint256 id)',
  'function award(uint256 id, uint8 winnerIndex, bytes decryptionProof)',
  'function markDelivered(uint256 id, string note)',
  'function release(uint256 id)',
  'function reclaim(uint256 id)',
  'function dispute(uint256 id)',
  'function resolve(uint256 id, bool paySupplier)',
  'function splitExpiredDispute(uint256 id)',
  'error InvalidTerms()',
  'error WrongStatus(uint8 current)',
  'error NotAuthorized()',
  'error TooEarly()',
  'error TooLate()',
  'error AlreadyQuoted()',
  'error QuotesFull()',
]);

export const tokenAbi = parseAbi([
  'function confidentialBalanceOf(address account) view returns (bytes32)',
  'function confidentialTransferAndCall(address to, bytes32 encryptedAmount, bytes inputProof, bytes data) returns (bytes32)',
  'function mint(address to, uint64 amount)',
  'function wrap(address to, uint256 amount) returns (bytes32)',
]);

export const erc20Abi = parseAbi([
  'function mint(address to, uint256 amount)',
  'function approve(address spender, uint256 amount) returns (bool)',
]);

const termsAbi = [
  {
    type: 'tuple',
    components: [
      { name: 'arbiter', type: 'address' },
      { name: 'quoteDeadline', type: 'uint40' },
      { name: 'deliveryWindow', type: 'uint40' },
      { name: 'reviewWindow', type: 'uint40' },
      { name: 'title', type: 'string' },
      { name: 'details', type: 'string' },
    ],
  },
] as const;

export type Terms = {
  arbiter: Address;
  quoteDeadline: number;
  deliveryWindow: number;
  reviewWindow: number;
  title: string;
  details: string;
};

export const encodeTerms = (terms: Terms) => encodeAbiParameters(termsAbi, [terms]);

export const publicClient = createPublicClient({ chain, transport: http(RPC), pollingInterval: isLocal ? 300 : 1500 });

const MNEMONIC = 'test test test test test test test test test test test junk';
export const localAccounts = ['Buyer', 'Arbiter', 'Supplier A', 'Supplier B', 'Supplier C'].map(
  (label, addressIndex) => ({
    label,
    account: mnemonicToAccount(MNEMONIC, { addressIndex }),
  }),
);

function makeSession(walletClient: ReturnType<typeof createWalletClient>, address: Address) {
  const fheChain = isLocal ? zamaLocal : zamaBsc;
  const sdk = new ZamaSDK(
    createConfig({
      chains: [fheChain],
      publicClient,
      walletClient,
      relayers: { [fheChain.id]: isLocal ? cleartext() : web() },
    } as Parameters<typeof createConfig>[0]),
  );
  return { address, sdk, walletClient };
}

export type Session = ReturnType<typeof makeSession>;

export function connectLocal(index: number): Session {
  const { account } = localAccounts[index]!;
  return makeSession(createWalletClient({ account, chain, transport: http(RPC) }), account.address);
}

export async function connectInjected(): Promise<Session> {
  const provider = window.ethereum;
  if (!provider) throw new Error('No browser wallet found. Install MetaMask or another EVM wallet, then reload.');
  const wallet = createWalletClient({ chain, transport: custom(provider) });
  const [address] = await wallet.requestAddresses();
  if (!address) throw new Error('The wallet did not share an account.');
  if ((await wallet.getChainId()) !== chain.id) {
    try {
      await wallet.switchChain({ id: chain.id });
    } catch {
      await wallet.addChain({ chain });
      await wallet.switchChain({ id: chain.id });
    }
  }
  return makeSession(createWalletClient({ account: address, chain, transport: custom(provider) }), address);
}

export async function send(
  session: Session,
  request: { address: Address; abi: any; functionName: string; args: unknown[] },
) {
  const { request: simulated } = await publicClient.simulateContract({
    ...request,
    account: session.walletClient.account!,
  } as Parameters<typeof publicClient.simulateContract>[0]);
  const hash = await session.walletClient.writeContract(
    simulated as Parameters<typeof session.walletClient.writeContract>[0],
  );
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error('The transaction failed onchain.');
  return hash;
}

export async function encrypt64(session: Session, contractAddress: Address, value: bigint) {
  const { encryptedValues, inputProof } = await session.sdk.encrypt({
    values: [{ value, type: 'euint64' }],
    contractAddress,
    userAddress: session.address,
  });
  return [encryptedValues[0] as Hex, inputProof] as const;
}

export async function decrypt64(session: Session, contractAddress: Address, encryptedValue: Hex) {
  if (/^0x0+$/.test(encryptedValue)) return 0n;
  const out = await session.sdk.decryption.decryptValues([{ encryptedValue, contractAddress }]);
  return BigInt(out[encryptedValue] as bigint);
}

export async function decryptWinner(session: Session, handle: Hex) {
  const out = await session.sdk.decryption.decryptPublicValues([handle]);
  return { index: Number(out.clearValues[handle]), proof: out.decryptionProof };
}
