import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { network } from 'hardhat';
import { encodeAbiParameters, type Address } from 'viem';

const DAY = 86_400;
const usd = (n: number) => BigInt(n) * 1_000_000n;
const Status = { Open: 1, Revealing: 2, Awarded: 3, Delivered: 4, Disputed: 5, Settled: 6, Refunded: 7 };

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

async function setup(budget = usd(1000)) {
  const { fhevm, viem, networkHelpers } = await network.create();
  const [buyer, arbiter, s1, s2, s3] = await viem.getWalletClients();
  const token = await viem.deployContract('TestConfidentialUSD');
  const market = await viem.deployContract('SealedQuote', [token.address]);
  await token.write.mint([buyer.account.address, usd(5000)]);

  const now = await networkHelpers.time.latest();
  const data = encodeAbiParameters(termsAbi, [
    {
      arbiter: arbiter.account.address,
      quoteDeadline: now + DAY,
      deliveryWindow: 7 * DAY,
      reviewWindow: 3 * DAY,
      title: 'Audit',
      details: 'Two contracts',
    },
  ]);
  const enc = await fhevm.helpers.encryptUint64({
    value: budget,
    contractAddress: token.address,
    userAddress: buyer.account.address,
  });
  await token.write.confidentialTransferAndCall([market.address, enc.externalEuint64, enc.inputProof, data], {
    account: buyer.account,
  });

  type Wallet = typeof buyer;
  const as = (w: Wallet) => ({ account: w.account });
  const quote = async (w: Wallet, price: bigint) => {
    const e = await fhevm.helpers.encryptUint64({
      value: price,
      contractAddress: market.address,
      userAddress: w.account.address,
    });
    await market.write.submitQuote([1n, e.externalEuint64, e.inputProof], as(w));
  };
  const balance = async (who: Address) =>
    fhevm.helpers.decryptUint64({
      euint64: await token.read.confidentialBalanceOf([who]),
      contractAddress: token.address,
      userAddress: who,
    });
  const status = async () => (await market.read.getRequest([1n])).status;
  const reveal = async () => {
    await networkHelpers.time.increase(DAY + 1);
    await market.write.requestReveal([1n]);
    const { bestIndex } = await market.read.getRequest([1n]);
    const out = await fhevm.helpers.decryptPublicUint8WithSignatures({ euint8: bestIndex });
    await market.write.award([1n, out.clearValue, out.checkSignaturesArgs.decryptionProof]);
    return out;
  };
  return { fhevm, viem, networkHelpers, buyer, arbiter, s1, s2, s3, token, market, as, quote, balance, status, reveal };
}

type Fixture = Awaited<ReturnType<typeof setup>>;
const awardToS2 = async (f: Fixture) => {
  await f.quote(f.s1, usd(800));
  await f.quote(f.s2, usd(600));
  await f.quote(f.s3, usd(900));
  await f.reveal();
};

void describe('SealedQuote', function () {
  void it('awards the lowest quote and pays it from the encrypted budget', async function () {
    const f = await setup();
    await awardToS2(f);
    const r = await f.market.read.getRequest([1n]);
    assert.equal(r.winner.toLowerCase(), f.s2.account.address.toLowerCase());

    await f.market.write.markDelivered([1n, 'ipfs://report'], f.as(f.s2));
    await f.market.write.release([1n], f.as(f.buyer));
    assert.equal(await f.status(), Status.Settled);
    assert.equal(await f.balance(f.s2.account.address), usd(600));
    assert.equal(await f.balance(f.buyer.account.address), usd(4400));
  });

  void it('keeps the budget and losing quotes unreadable to everyone else', async function () {
    const f = await setup();
    await awardToS2(f);
    const { market, fhevm, buyer, s1, s2 } = f;
    const { budget, bestPrice } = await market.read.getRequest([1n]);
    const losing = await market.read.getQuote([1n, s1.account.address]);
    const read = (euint64: typeof budget, w: typeof buyer) =>
      fhevm.helpers.decryptUint64({ euint64, contractAddress: market.address, userAddress: w.account.address });

    assert.equal(await read(losing, s1), usd(800));
    assert.equal(await read(bestPrice, buyer), usd(600));
    assert.equal(await read(bestPrice, s2), usd(600));
    await assert.rejects(read(losing, buyer));
    await assert.rejects(read(losing, s2));
    await assert.rejects(read(bestPrice, s1));
    await assert.rejects(read(budget, s2));
    await assert.rejects(fhevm.helpers.decryptPublicUint64({ euint64: losing }));
  });

  void it('gives a tie to the earliest quote', async function () {
    const f = await setup();
    await f.quote(f.s3, usd(500));
    await f.quote(f.s1, usd(500));
    assert.equal((await f.reveal()).clearValue, 1);
  });

  void it('accepts a quote equal to the budget', async function () {
    const f = await setup();
    await f.quote(f.s1, usd(1000));
    assert.equal((await f.reveal()).clearValue, 1);
  });

  void it('refunds the buyer when every quote is zero or over budget', async function () {
    const f = await setup();
    await f.quote(f.s1, usd(1001));
    await f.quote(f.s2, 0n);
    assert.equal((await f.reveal()).clearValue, 0);
    assert.equal(await f.status(), Status.Refunded);
    assert.equal(await f.balance(f.buyer.account.address), usd(5000));
  });

  void it('refunds the buyer when nobody quotes', async function () {
    const f = await setup();
    await f.networkHelpers.time.increase(DAY + 1);
    await f.market.write.requestReveal([1n]);
    assert.equal(await f.status(), Status.Refunded);
    assert.equal(await f.balance(f.buyer.account.address), usd(5000));
  });

  void it('rejects a forged winner', async function () {
    const f = await setup();
    await f.quote(f.s1, usd(800));
    await f.quote(f.s2, usd(600));
    await f.networkHelpers.time.increase(DAY + 1);
    await f.market.write.requestReveal([1n]);
    const { bestIndex } = await f.market.read.getRequest([1n]);
    const { checkSignaturesArgs } = await f.fhevm.helpers.decryptPublicUint8WithSignatures({ euint8: bestIndex });
    await assert.rejects(f.market.write.award([1n, 1, checkSignaturesArgs.decryptionProof]));
  });

  void it('enforces quoting rules', async function () {
    const f = await setup();
    await f.quote(f.s1, usd(800));
    await f.viem.assertions.revertWithCustomError(f.quote(f.s1, usd(1)), f.market, 'AlreadyQuoted');
    await f.viem.assertions.revertWithCustomError(f.quote(f.buyer, usd(1)), f.market, 'NotAuthorized');
    await f.viem.assertions.revertWithCustomError(f.quote(f.arbiter, usd(1)), f.market, 'NotAuthorized');
    await f.viem.assertions.revertWithCustomError(f.market.write.requestReveal([1n]), f.market, 'TooEarly');
    await f.networkHelpers.time.increase(DAY + 1);
    await f.viem.assertions.revertWithCustomError(f.quote(f.s2, usd(1)), f.market, 'TooLate');
  });

  void it('lets the supplier collect when the buyer stays silent', async function () {
    const f = await setup();
    await awardToS2(f);
    await f.market.write.markDelivered([1n, 'done'], f.as(f.s2));
    await f.viem.assertions.revertWithCustomError(f.market.write.release([1n], f.as(f.s2)), f.market, 'TooEarly');
    await f.networkHelpers.time.increase(3 * DAY + 1);
    await f.market.write.release([1n], f.as(f.s2));
    assert.equal(await f.balance(f.s2.account.address), usd(600));
  });

  void it('lets the buyer reclaim after a missed delivery', async function () {
    const f = await setup();
    await awardToS2(f);
    await f.viem.assertions.revertWithCustomError(f.market.write.reclaim([1n], f.as(f.buyer)), f.market, 'TooEarly');
    await f.networkHelpers.time.increase(7 * DAY + 1);
    await f.market.write.reclaim([1n], f.as(f.buyer));
    assert.equal(await f.balance(f.buyer.account.address), usd(5000));
  });

  void it('lets the buyer reclaim when no winner is proven in time', async function () {
    const f = await setup();
    await f.quote(f.s1, usd(700));
    await f.networkHelpers.time.increase(DAY + 1);
    await f.market.write.requestReveal([1n]);
    await f.viem.assertions.revertWithCustomError(f.market.write.reclaim([1n], f.as(f.buyer)), f.market, 'TooEarly');
    await f.networkHelpers.time.increase(7 * DAY + 1);
    await f.market.write.reclaim([1n], f.as(f.buyer));
    assert.equal(await f.balance(f.buyer.account.address), usd(5000));
  });

  for (const pay of [true, false]) {
    void it('lets only the arbiter resolve a dispute, paySupplier=' + String(pay), async function () {
      const f = await setup();
      await awardToS2(f);
      await f.market.write.markDelivered([1n, 'done'], f.as(f.s2));
      await f.market.write.dispute([1n], f.as(f.buyer));
      await f.viem.assertions.revertWithCustomError(
        f.market.write.resolve([1n, pay], f.as(f.buyer)),
        f.market,
        'NotAuthorized',
      );
      await f.market.write.resolve([1n, pay], f.as(f.arbiter));
      assert.equal(await f.status(), pay ? Status.Settled : Status.Refunded);
      assert.equal(await f.balance(f.buyer.account.address), pay ? usd(4400) : usd(5000));
    });
  }

  void it('splits the price when the arbiter never answers', async function () {
    const f = await setup();
    await awardToS2(f);
    await f.market.write.markDelivered([1n, 'done'], f.as(f.s2));
    await f.market.write.dispute([1n], f.as(f.buyer));
    await f.networkHelpers.time.increase(30 * DAY + 1);
    await f.market.write.splitExpiredDispute([1n]);
    assert.equal(await f.balance(f.s2.account.address), usd(300));
    assert.equal(await f.balance(f.buyer.account.address), usd(4700));
  });

  void it('only opens requests through the payment token', async function () {
    const f = await setup();
    await f.viem.assertions.revertWithCustomError(
      f.market.write.onConfidentialTransferReceived([
        f.buyer.account.address,
        f.buyer.account.address,
        ('0x' + '00'.repeat(32)) as `0x${string}`,
        '0x',
      ]),
      f.market,
      'OnlyToken',
    );
  });
});
