import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { BaseError, formatUnits, isAddress, parseUnits, type Address, type Hex } from 'viem';

import {
  connectInjected,
  connectLocal,
  decrypt64,
  decryptWinner,
  encodeTerms,
  encrypt64,
  erc20Abi,
  isLocal,
  localAccounts,
  MARKET,
  marketAbi,
  publicClient,
  send,
  TOKEN,
  tokenAbi,
  UNDERLYING,
  type Session,
} from './chain';

const STATUS = ['None', 'Open', 'Choosing winner', 'Awarded', 'Delivered', 'Disputed', 'Paid', 'Refunded'];
const short = (a: string) => a.slice(0, 6) + '…' + a.slice(-4);
const usd = (n: bigint) => Number(formatUnits(n, 6)).toLocaleString('en-US', { maximumFractionDigits: 6 }) + ' cUSDC';
const same = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
const when = (s: number) => new Date(s * 1000).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
const inputTime = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

async function loadRequests() {
  const [count, block] = await Promise.all([
    publicClient.readContract({ address: MARKET, abi: marketAbi, functionName: 'requestCount' }),
    publicClient.getBlock(),
  ]);
  const ids = Array.from({ length: Number(count) }, (_, i) => BigInt(i + 1)).reverse();
  const items = await Promise.all(
    ids.map(async (id) => {
      const [request, suppliers] = await Promise.all([
        publicClient.readContract({ address: MARKET, abi: marketAbi, functionName: 'getRequest', args: [id] }),
        publicClient.readContract({ address: MARKET, abi: marketAbi, functionName: 'getSuppliers', args: [id] }),
      ]);
      return { id, suppliers, ...request };
    }),
  );
  return { items, now: Number(block.timestamp) };
}
type Item = Awaited<ReturnType<typeof loadRequests>>['items'][number];
const amountInput = {
  inputMode: 'decimal',
  pattern: '(?=.*[1-9])[0-9]{1,12}([.][0-9]{1,6})?',
  title: 'A plain number above 0 with up to 6 decimals, such as 1250.50',
} as const;
type Run = (label: string | (() => string), action: () => Promise<unknown>) => Promise<void>;

function Secret({
  session,
  contract,
  handle,
  label,
}: {
  session: Session;
  contract: Address;
  handle: Hex;
  label: string;
}) {
  const [value, setValue] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setValue(undefined);
    setFailed(false);
  }, [handle, session]);
  const show = async () => {
    setBusy(true);
    try {
      setValue(usd(await decrypt64(session, contract, handle)));
    } catch {
      setFailed(true);
    }
    setBusy(false);
  };
  return (
    <div className="secret">
      <span>{label}</span>
      {value ? (
        <strong>{value}</strong>
      ) : (
        <button className="link" disabled={busy} onClick={show}>
          {busy ? 'Decrypting…' : failed ? 'Could not decrypt. Try again' : 'Decrypt'}
        </button>
      )}
    </div>
  );
}

function CreateForm({ session, run, now }: { session: Session; run: Run; now: number }) {
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const text = (k: string) => String(f.get(k)).trim();
    void run('Request published', async () => {
      const arbiter = text('arbiter');
      if (!isAddress(arbiter)) throw new Error('The arbiter must be a valid address.');
      if (same(arbiter, session.address)) throw new Error('The arbiter must be someone other than you.');
      const quoteDeadline = Math.floor(new Date(text('deadline')).getTime() / 1000);
      if (quoteDeadline <= now) throw new Error('The quote deadline must be in the future.');
      const data = encodeTerms({
        arbiter,
        quoteDeadline,
        deliveryWindow: Math.round(Number(text('delivery')) * 86_400),
        reviewWindow: Math.round(Number(text('review')) * 86_400),
        title: text('title'),
        details: text('details'),
      });
      const [amount, proof] = await encrypt64(session, TOKEN, parseUnits(text('budget'), 6));
      await send(session, {
        address: TOKEN,
        abi: tokenAbi,
        functionName: 'confidentialTransferAndCall',
        args: [MARKET, amount, proof, data],
      });
      form.reset();
    });
  };
  return (
    <form className="card form" onSubmit={submit}>
      <h2>Request quotes</h2>
      <label>
        What do you need?
        <input name="title" required maxLength={100} placeholder="Security review of two contracts" />
      </label>
      <label>
        Scope and acceptance criteria (public)
        <textarea name="details" required maxLength={1000} rows={3} />
      </label>
      <label>
        Maximum budget, in cUSDC (encrypted)
        <input name="budget" {...amountInput} required />
      </label>
      <label>
        Quotes close at
        <input
          name="deadline"
          type="datetime-local"
          required
          defaultValue={inputTime(new Date(now * 1000 + 86_400_000))}
        />
      </label>
      <div className="two">
        <label>
          Days to deliver
          <input name="delivery" type="number" min="0.01" max="365" step="0.01" defaultValue="14" required />
        </label>
        <label>
          Days to review
          <input name="review" type="number" min="0.01" max="365" step="0.01" defaultValue="5" required />
        </label>
      </div>
      <label>
        Arbiter address
        <input
          name="arbiter"
          required
          placeholder="0x…"
          defaultValue={isLocal ? localAccounts[1]!.account.address : ''}
        />
      </label>
      <button>Lock budget and publish</button>
      <p className="hint">
        Suppliers never see your budget. If your balance is too low, the locked budget is zero and no quote can win.
      </p>
    </form>
  );
}

function RequestCard({ item, session, run, now }: { item: Item; session?: Session; run: Run; now: number }) {
  const [price, setPrice] = useState('');
  const [note, setNote] = useState('');
  const [quote, setQuote] = useState<Hex>();
  const me = session?.address;
  const isBuyer = same(me, item.buyer);
  const isWinner = same(me, item.winner);
  const isArbiter = same(me, item.arbiter);
  const quoted = item.suppliers.some((s) => same(s, me));
  const closed = now >= item.quoteDeadline;
  const late = now > item.stepDeadline;

  useEffect(() => {
    setQuote(undefined);
    if (!quoted || !me) return;
    void publicClient
      .readContract({ address: MARKET, abi: marketAbi, functionName: 'getQuote', args: [item.id, me] })
      .then(setQuote);
  }, [quoted, me, item.id]);

  const call = (label: string, functionName: string, args: unknown[] = []) =>
    run(label, () => send(session!, { address: MARKET, abi: marketAbi, functionName, args: [item.id, ...args] }));
  const submitQuote = (e: FormEvent) => {
    e.preventDefault();
    void run('Quote sealed and submitted', async () => {
      const [value, proof] = await encrypt64(session!, MARKET, parseUnits(price, 6));
      await send(session!, {
        address: MARKET,
        abi: marketAbi,
        functionName: 'submitQuote',
        args: [item.id, value, proof],
      });
    });
  };
  const chooseWinner = () => {
    let winner = 0;
    const outcome = () => (winner ? 'Winner recorded' : 'No quote fits the budget, so the buyer was refunded');
    return run(outcome, async () => {
      if (item.status === 1) {
        await send(session!, { address: MARKET, abi: marketAbi, functionName: 'requestReveal', args: [item.id] });
        if (!item.suppliers.length) return;
      }
      const { index, proof } = await decryptWinner(session!, item.bestIndex);
      await send(session!, { address: MARKET, abi: marketAbi, functionName: 'award', args: [item.id, index, proof] });
      winner = index;
    });
  };

  const actions: ReactNode[] = [];
  if (session) {
    if (item.status === 1 && !closed && !isBuyer && !isArbiter && !quoted) {
      actions.push(
        <form key="q" className="inline" onSubmit={submitQuote}>
          <input
            aria-label="Your price in cUSDC"
            {...amountInput}
            required
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            placeholder="Your price in cUSDC"
          />
          <button>Seal quote</button>
        </form>,
      );
    }
    if ((item.status === 1 && closed) || item.status === 2)
      actions.push(
        <button key="w" onClick={chooseWinner}>
          Choose lowest quote
        </button>,
      );
    if (item.status === 3 && isWinner && !late) {
      actions.push(
        <form
          key="d"
          className="inline"
          onSubmit={(e) => {
            e.preventDefault();
            void call('Delivery recorded', 'markDelivered', [note]);
          }}
        >
          <input
            aria-label="Link to the delivered work"
            required
            maxLength={500}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Link to the delivered work"
          />
          <button>Mark delivered</button>
        </form>,
      );
    }
    if (isBuyer && (item.status === 3 || item.status === 4))
      actions.push(
        <button key="r" onClick={() => call('Supplier paid', 'release')}>
          Accept and pay
        </button>,
      );
    if (isBuyer && item.status === 4 && !late)
      actions.push(
        <button key="x" className="quiet" onClick={() => call('Dispute opened', 'dispute')}>
          Dispute
        </button>,
      );
    if (isBuyer && (item.status === 2 || item.status === 3) && late)
      actions.push(
        <button key="b" className="quiet" onClick={() => call('Budget returned', 'reclaim')}>
          Reclaim budget
        </button>,
      );
    if (!isBuyer && item.status === 4 && late)
      actions.push(
        <button key="c" onClick={() => call('Supplier paid', 'release')}>
          Release payment
        </button>,
      );
    if (isArbiter && item.status === 5 && !late) {
      actions.push(
        <button key="p" onClick={() => call('Supplier paid', 'resolve', [true])}>
          Pay supplier
        </button>,
      );
      actions.push(
        <button key="f" className="quiet" onClick={() => call('Buyer refunded', 'resolve', [false])}>
          Refund buyer
        </button>,
      );
    }
    if (item.status === 5 && late)
      actions.push(
        <button key="s" onClick={() => call('Price split', 'splitExpiredDispute')}>
          Split price
        </button>,
      );
  }

  const deadline =
    item.status === 1
      ? (closed ? 'Quotes closed ' : 'Quotes close ') + when(item.quoteDeadline)
      : item.status === 3
        ? 'Delivery due ' + when(item.stepDeadline)
        : item.status === 4
          ? 'Review ends ' + when(item.stepDeadline)
          : item.status === 5
            ? 'Arbiter decides by ' + when(item.stepDeadline)
            : '';
  const role = isBuyer
    ? 'You are the buyer'
    : isWinner
      ? 'You won'
      : isArbiter
        ? 'You are the arbiter'
        : quoted
          ? 'You sent a quote'
          : '';

  return (
    <article className="card">
      <header>
        <h3>{item.title}</h3>
        <span className={'badge s' + item.status}>{STATUS[item.status]}</span>
      </header>
      <p className="details">{item.details}</p>
      <p className="meta">
        Buyer {short(item.buyer)} · {item.suppliers.length} sealed {item.suppliers.length === 1 ? 'quote' : 'quotes'}
        {deadline && ' · ' + deadline}
        {role && ' · '}
        {role && <b>{role}</b>}
      </p>
      {!/^0x0+$/.test(item.winner) && (
        <p className="meta">Winner {short(item.winner)}. The price is visible only to the buyer and the winner.</p>
      )}
      {item.deliveryNote && <p className="meta">Delivery: {item.deliveryNote}</p>}
      {session && (isBuyer || quoted) && (
        <div className="secrets">
          {isBuyer && <Secret session={session} contract={MARKET} handle={item.budget} label="Your budget" />}
          {quote && <Secret session={session} contract={MARKET} handle={quote} label="Your quote" />}
          {isBuyer && item.status >= 3 && !/^0x0+$/.test(item.winner) && (
            <Secret session={session} contract={MARKET} handle={item.bestPrice} label="Winning price" />
          )}
        </div>
      )}
      {actions.length > 0 && <div className="actions">{actions}</div>}
    </article>
  );
}

export function App() {
  const [session, setSession] = useState<Session>();
  const [data, setData] = useState<{ items: Item[]; now: number }>();
  const [balance, setBalance] = useState<Hex>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();

  const refresh = useCallback(async () => {
    try {
      setData(await loadRequests());
      if (session) {
        setBalance(
          await publicClient.readContract({
            address: TOKEN,
            abi: tokenAbi,
            functionName: 'confidentialBalanceOf',
            args: [session.address],
          }),
        );
      }
    } catch (e) {
      setNotice({
        error: true,
        text: 'Could not load requests: ' + (e instanceof BaseError ? e.shortMessage : String(e)),
      });
    }
  }, [session]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 10_000);
    return () => clearInterval(timer);
  }, [refresh]);
  useEffect(() => () => session?.sdk.terminate(), [session]);
  useEffect(() => {
    const provider = window.ethereum;
    if (isLocal || !provider) return;
    const reset = () => setSession(undefined);
    provider.on('accountsChanged', reset);
    provider.on('chainChanged', reset);
    return () => {
      provider.removeListener('accountsChanged', reset);
      provider.removeListener('chainChanged', reset);
    };
  }, []);

  const run: Run = async (label, action) => {
    setBusy(true);
    setNotice({ text: 'Working… confirm any request in your wallet.' });
    try {
      await action();
      setNotice({ text: (typeof label === 'string' ? label : label()) + '.' });
      await refresh();
    } catch (e) {
      console.error(e, e instanceof Error ? e.cause : '');
      setNotice({
        error: true,
        text: e instanceof BaseError ? e.shortMessage : e instanceof Error ? e.message : String(e),
      });
    }
    setBusy(false);
  };
  const fund = () =>
    run('Added 1,000 test cUSDC', async () => {
      const amount = 1_000_000_000n;
      if (isLocal)
        return send(session!, {
          address: TOKEN,
          abi: tokenAbi,
          functionName: 'mint',
          args: [session!.address, amount],
        });
      await send(session!, {
        address: UNDERLYING,
        abi: erc20Abi,
        functionName: 'mint',
        args: [session!.address, amount],
      });
      await send(session!, { address: UNDERLYING, abi: erc20Abi, functionName: 'approve', args: [TOKEN, amount] });
      return send(session!, { address: TOKEN, abi: tokenAbi, functionName: 'wrap', args: [session!.address, amount] });
    });

  return (
    <>
      <nav>
        <span className="logo">SealedQuote</span>
        {isLocal ? (
          <select
            aria-label="Test account"
            value={session ? localAccounts.findIndex((a) => same(a.account.address, session.address)) : ''}
            onChange={(e) => setSession(connectLocal(Number(e.target.value)))}
          >
            <option value="" disabled>
              Choose a test account
            </option>
            {localAccounts.map((a, i) => (
              <option key={a.label} value={i}>
                {a.label}
              </option>
            ))}
          </select>
        ) : session ? (
          <span className="addr">{short(session.address)}</span>
        ) : (
          <button onClick={() => run('Wallet connected', async () => setSession(await connectInjected()))}>
            Connect wallet
          </button>
        )}
      </nav>
      <main>
        <section className="hero">
          <h1>Get quotes without showing your hand</h1>
          <p>
            Your budget, every quote and the final payment stay encrypted onchain. The contract finds the lowest quote
            without anyone reading the others.
          </p>
        </section>
        {notice && (
          <div role="status" className={'notice' + (notice.error ? ' error' : '')}>
            {notice.text}
          </div>
        )}
        <fieldset disabled={busy} className="layout">
          <aside>
            {session ? (
              <>
                <div className="card wallet">
                  {balance && <Secret session={session} contract={TOKEN} handle={balance} label="Your balance" />}
                  <button className="quiet" onClick={fund}>
                    Get 1,000 test cUSDC
                  </button>
                </div>
                {data && <CreateForm key={session.address} session={session} run={run} now={data.now} />}
              </>
            ) : (
              <div className="card">
                <h2>Start here</h2>
                <p>
                  {isLocal ? 'Choose a test account' : 'Connect a wallet on BNB Smart Chain testnet'} to request or send
                  quotes.
                </p>
              </div>
            )}
          </aside>
          <section>
            <h2>Requests</h2>
            {!data ? (
              <p>Loading…</p>
            ) : data.items.length === 0 ? (
              <p>No requests yet. Publish the first one.</p>
            ) : (
              data.items.map((item) => (
                <RequestCard
                  key={item.id + '-' + session?.address}
                  item={item}
                  session={session}
                  run={run}
                  now={data.now}
                />
              ))
            )}
          </section>
        </fieldset>
      </main>
    </>
  );
}
