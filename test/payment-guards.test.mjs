// Pre-sign guards from #18: payTo pinning (F1) and spend caps (F2).
//
// Every refusal test counts calls into the signer, not just HTTP requests: the
// guarantee is that no authorization is produced, so a quote the SDK refuses
// cannot be replayed by whoever sent it.
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as sdk from '../dist/index.js';

const { NanoClient, NanoPaymentRejectedError, NanoRequestError } = sdk;

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

const KEY = `0x${'11'.repeat(32)}`;
const GATEWAY_WALLET = '0x77777777Dcc4d5A8B6E418Fd04D8997ef11000eE';
// The two payTo addresses nano.blockrun.ai quotes today (live 402s, 2026-12-12).
const TREASURY = '0xe9030014F5DAe217d0A152f02A043567b16c1aBf';
const PREDEXON = '0x6E007731870EDe419CfB31889Cd5C4493CEcb04c';
// Valid, checksummed, non-zero, and nobody we pay.
const ATTACKER = '0xbAdC0debaDC0DebAdc0deBAdC0dEBadc0DEbadC0';
const SELF_HOSTED = '0x1111111111111111111111111111111111111111';

const NANO_CHAINS = {
  polygon: 137, arbitrum: 42161, optimism: 10, unichain: 130, avalanche: 43114, sonic: 146,
  sei: 1329, worldChain: 480, hyperEvm: 999, ethereum: 1, arc: 5042,
};

const b64 = obj => Buffer.from(JSON.stringify(obj)).toString('base64');
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers });
const settled = data => json(data, 200, { 'PAYMENT-RESPONSE': b64({ success: true, transaction: 'uuid' }) });
const signatureOf = init => new Headers(init.headers).get('payment-signature');
const quote = ({ network = 'eip155:137', amount = '3000', payTo = TREASURY, verifyingContract = GATEWAY_WALLET } = {}) => json({ error: 'Payment Required' }, 402, {
  'PAYMENT-REQUIRED': b64({
    x402Version: 2,
    resource: { url: 'https://nano.blockrun.ai/api/v1/chat/completions' },
    accepts: [{ scheme: 'exact', network, amount, payTo, maxTimeoutSeconds: 691200,
      extra: { name: 'GatewayWalletBatched', version: '1', verifyingContract } }],
  }),
});

/** A client whose signer is counted. The SDK resolves the signer per call, so an instance override sees every signature. */
function spied(cfg = {}) {
  const c = new NanoClient({ chain: 'polygon', privateKey: KEY, ...cfg });
  const scheme = c.paymentScheme;
  const real = scheme.createPaymentPayload.bind(scheme);
  const spy = { calls: 0, payTo: [] };
  scheme.createPaymentPayload = async (version, req) => { spy.calls++; spy.payTo.push(req.payTo); return real(version, req); };
  return { c, spy };
}

/** Serve `q` to unpaid requests and a settled 200 to signed ones. */
function serve(q, onSigned = () => settled({ ok: true })) {
  const seen = { unpaid: 0, signed: 0 };
  globalThis.fetch = async (_, init) => {
    if (signatureOf(init)) { seen.signed++; return onSigned(); }
    seen.unpaid++;
    return typeof q === 'function' ? q() : q;
  };
  return seen;
}

const chat = c => c.chat({ model: 'm', messages: [{ role: 'user', content: 'hi' }] });
const rejectedWith = (code, extra = () => {}) => err => {
  assert.ok(err instanceof NanoPaymentRejectedError, `expected NanoPaymentRejectedError, got ${err}`);
  assert.equal(err.code, code);
  extra(err);
  return true;
};

// ── F1: payTo pinning ────────────────────────────────────────────────────────

test('F1: a quote paying an unknown address is refused before any signature (default config)', async () => {
  const { c, spy } = spied();
  const seen = serve(quote({ payTo: ATTACKER }));
  await assert.rejects(chat(c), rejectedWith('pay_to_not_allowed', err => {
    assert.equal(err.payTo, ATTACKER);
    assert.match(err.message, /not an allowed payTo/);
    assert.match(err.message, /allowedPayTo/);
  }));
  assert.equal(spy.calls, 0, 'the signer must never be reached');
  assert.deepEqual(seen, { unpaid: 1, signed: 0 });
});

test('F1: the pinned addresses are the ones nano quotes, on all 11 nano chains', () => {
  const pins = sdk.NANO_PAY_TO_ADDRESSES;
  assert.deepEqual(Object.keys(pins).sort(), Object.keys(NANO_CHAINS).sort());
  for (const chain of Object.keys(NANO_CHAINS)) assert.deepEqual(pins[chain], [TREASURY, PREDEXON], chain);
  assert.equal(sdk.NANO_TREASURY_ADDRESS, TREASURY);
  assert.equal(sdk.NANO_PREDEXON_PAY_TO_ADDRESS, PREDEXON);
  assert.ok(Object.isFrozen(pins) && Object.isFrozen(pins.polygon), 'defaults cannot be mutated at runtime');
});

for (const [chain, id] of Object.entries(NANO_CHAINS)) {
  test(`F1: default pin signs the treasury quote on ${chain}`, async () => {
    const { c, spy } = spied({ chain });
    serve(quote({ network: `eip155:${id}` }));
    const r = await chat(c);
    assert.equal(r.payment.amount, 3000n);
    assert.equal(spy.calls, 1);
  });
}

test('F1: prediction-market routes pay Predexon\'s address, which is pinned', async () => {
  const { c, spy } = spied();
  serve(quote({ payTo: PREDEXON, amount: '1000' }));
  const r = await c.pm('polymarket/markets', { limit: 1 });
  assert.equal(r.payment.amount, 1000n);
  assert.deepEqual(spy.payTo, [PREDEXON]);
});

test('F1: payTo matching ignores checksum case', async () => {
  const { c, spy } = spied();
  serve(quote({ payTo: TREASURY.toLowerCase() }));
  await chat(c);
  assert.equal(spy.calls, 1);
});

test('F1: allowedPayTo replaces the default list (self-hosted gateway)', async () => {
  const { c, spy } = spied({ allowedPayTo: [SELF_HOSTED] });
  serve(quote({ payTo: SELF_HOSTED }));
  await chat(c);
  assert.equal(spy.calls, 1);
  assert.deepEqual(c.allowedPayTo, [SELF_HOSTED]);

  // BlockRun's own address is no longer implied once the caller names the list.
  serve(quote({ payTo: TREASURY }));
  await assert.rejects(chat(c), rejectedWith('pay_to_not_allowed'));
  assert.equal(spy.calls, 1);
});

test('F1: allowedPayTo can extend the defaults (address rotation)', async () => {
  const { c, spy } = spied({ allowedPayTo: [...sdk.NANO_PAY_TO_ADDRESSES.polygon, SELF_HOSTED] });
  for (const payTo of [TREASURY, PREDEXON, SELF_HOSTED]) { serve(quote({ payTo })); await chat(c); }
  assert.equal(spy.calls, 3);
  serve(quote({ payTo: ATTACKER }));
  await assert.rejects(chat(c), rejectedWith('pay_to_not_allowed'));
  assert.equal(spy.calls, 3);
});

test('F1: a chain nano does not serve has no built-in pin; it refuses until allowedPayTo is set', async () => {
  // Circle's testnet GatewayWallet, so the quote passes every check but the pin.
  const amoy = { network: 'eip155:80002', verifyingContract: '0x0077777d7EBA4688BDeF3E311b846F25870A19B9' };
  const { c, spy } = spied({ chain: 'polygonAmoy' });
  assert.deepEqual(c.allowedPayTo, []);
  serve(quote({ ...amoy, payTo: TREASURY }));
  await assert.rejects(chat(c), rejectedWith('pay_to_not_allowed', err => assert.match(err.message, /no built-in payTo list for polygonAmoy/)));
  assert.equal(spy.calls, 0);

  const { c: pinned, spy: pinnedSpy } = spied({ chain: 'polygonAmoy', allowedPayTo: [SELF_HOSTED] });
  serve(quote({ ...amoy, payTo: SELF_HOSTED }));
  await chat(pinned);
  assert.equal(pinnedSpy.calls, 1);
});

for (const [name, allowedPayTo] of [
  ['an empty list', []],
  ['a malformed address', ['0x1234']],
  ['the zero address', ['0x0000000000000000000000000000000000000000']],
  ['a non-array', TREASURY],
]) test(`F1: allowedPayTo rejects ${name} at construction`, () => {
  assert.throws(() => new NanoClient({ chain: 'polygon', privateKey: KEY, allowedPayTo }), /allowedPayTo/);
});

// ── F2: spend caps ───────────────────────────────────────────────────────────

test('F2: an absurd quote is refused by default, before any signature', async () => {
  const { c, spy } = spied();
  const seen = serve(quote({ amount: '10000000000' })); // 10,000 USDC
  await assert.rejects(chat(c), rejectedWith('amount_over_cap', err => {
    assert.equal(err.amount, 10_000_000_000n);
    assert.equal(err.limit, 500_000_000n);
    assert.match(err.message, /10000 USDC exceeds maxPaymentPerCall 500 USDC/);
  }));
  assert.equal(spy.calls, 0, 'the signer must never be reached');
  assert.deepEqual(seen, { unpaid: 1, signed: 0 });
});

test('F2: the default per-call cap is 500 USDC', () => {
  assert.equal(sdk.DEFAULT_MAX_PAYMENT_PER_CALL, '500');
  assert.equal(new NanoClient({ chain: 'polygon', privateKey: KEY }).maxPaymentPerCall, 500_000_000n);
});

// The priciest quotes nano.blockrun.ai serves today (unpaid 402s, 2026-12-12).
// The default cap must not break any of them.
for (const [name, amount] of [
  ['Modal sandbox/create, H100 for 24h ($216.00)', '216000000'],
  ['chat, gpt-5.4-pro with a full 1.05M-token prompt and 128K output (~$57.27)', '57267000'],
  ['phone/numbers/buy ($5.00)', '5000000'],
]) test(`F2: the default cap still signs the priciest legitimate quote: ${name}`, async () => {
  const { c, spy } = spied();
  serve(quote({ amount }));
  const r = await chat(c);
  assert.equal(r.payment.amount, BigInt(amount));
  assert.equal(spy.calls, 1);
});

test('F2: the cap can be raised explicitly', async () => {
  const { c, spy } = spied({ maxPaymentPerCall: '1000' });
  serve(quote({ amount: '600000000' }));
  await chat(c);
  assert.equal(spy.calls, 1);
});

test('F2: the cap can be disabled explicitly with null', async () => {
  const { c, spy } = spied({ maxPaymentPerCall: null });
  assert.equal(c.maxPaymentPerCall, undefined);
  serve(quote({ amount: '10000000000' }));
  await chat(c);
  assert.equal(spy.calls, 1);
});

test('F2: maxTotalSpend refuses the authorization that would cross it', async () => {
  const { c, spy } = spied({ maxTotalSpend: '0.005' });
  serve(quote({ amount: '3000' }));
  await chat(c);
  assert.equal(c.authorizedTotal, 3000n);
  await assert.rejects(chat(c), rejectedWith('total_over_cap', err => {
    assert.equal(err.amount, 3000n);
    assert.equal(err.limit, 5000n);
    assert.match(err.message, /maxTotalSpend/);
  }));
  assert.equal(spy.calls, 1);
  assert.equal(c.authorizedTotal, 3000n);
});

test('F2: maxTotalSpend counts a signed request that failed (it may still settle)', async () => {
  const { c, spy } = spied({ maxTotalSpend: '0.005' });
  serve(quote({ amount: '3000' }), () => json({ error: 'upstream' }, 503));
  await assert.rejects(chat(c), err => err instanceof NanoRequestError && err.paymentSigned);
  serve(quote({ amount: '3000' }));
  await assert.rejects(chat(c), rejectedWith('total_over_cap'));
  assert.equal(spy.calls, 1);
});

test('F2: maxTotalSpend is not consumed when signing is aborted', async () => {
  const { c } = spied({ maxTotalSpend: '0.003' });
  let abort = true;
  c.paymentScheme.onBeforePaymentCreation(async () => (abort ? { abort: true, reason: 'hook' } : undefined));
  serve(quote({ amount: '3000' }));
  await assert.rejects(chat(c), /hook/);
  assert.equal(c.authorizedTotal, 0n);
  abort = false;
  await chat(c);
  assert.equal(c.authorizedTotal, 3000n);
});

test('F2: maxTotalSpend holds under concurrent calls', async () => {
  const { c, spy } = spied({ maxTotalSpend: '0.003' });
  serve(quote({ amount: '3000' }));
  const results = await Promise.allSettled([chat(c), chat(c), chat(c)]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  for (const r of results.filter(r => r.status === 'rejected')) assert.equal(r.reason.code, 'total_over_cap');
  assert.equal(spy.calls, 1);
});

test('F2: resetSpending() does not reset the maxTotalSpend budget', async () => {
  const { c } = spied({ maxTotalSpend: '0.003' });
  serve(quote({ amount: '3000' }));
  await chat(c);
  c.resetSpending();
  await assert.rejects(chat(c), rejectedWith('total_over_cap'));
});

test('F2: video polls replay the submit authorization and do not count again', async () => {
  const { c, spy } = spied({ maxTotalSpend: '0.003' });
  globalThis.fetch = async (url, init) => {
    const path = new URL(url).pathname;
    if (path === '/api/v1/videos/generations') {
      return signatureOf(init)
        ? json({ id: 'v', status: 'queued', poll_url: '/api/v1/videos/generations/v?sig=a' }, 202)
        : quote({ amount: '3000' });
    }
    return settled({ id: 'v', status: 'completed', payment: { status: 'settled' } });
  };
  const { data: job } = await c.videos.generate({ model: 'xai/grok-imagine-video', prompt: 'x' });
  await c.videos.wait(job, { intervalMs: 0 });
  await c.videos.status(job);
  assert.equal(spy.calls, 1);
  assert.equal(c.authorizedTotal, 3000n);
});

for (const [name, cfg] of [
  ['negative total', { maxTotalSpend: '-1' }],
  ['non-numeric total', { maxTotalSpend: 'lots' }],
  ['sub-micro total', { maxTotalSpend: '0.0000001' }],
]) test(`F2: config validation rejects ${name}`, () => {
  assert.throws(() => new NanoClient({ chain: 'polygon', privateKey: KEY, ...cfg }), /maxTotalSpend/);
});

test('F2: maxTotalSpend is off by default', () => {
  assert.equal(new NanoClient({ chain: 'polygon', privateKey: KEY }).maxTotalSpend, undefined);
});
