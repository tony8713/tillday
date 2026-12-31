import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { DAY, RECIPIENT, STARTED, priceFor, validatePass } from './checkout.mjs'
import { buildReport, exportCsv, exportPrint, sampleReport } from './report.mjs'

const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
const buyer = '0x' + '1'.repeat(40)
const stranger = '0x' + '2'.repeat(40)
const hash = '0x' + 'a'.repeat(64)
const blockHash = '0x' + 'b'.repeat(64)
const paid = STARTED + 3600
const hex = value => '0x' + value.toString(16)
const topic = address => '0x' + address.slice(2).toLowerCase().padStart(64, '0')
const originalFetch = globalThis.fetch
let copy = 0

afterEach(() => { globalThis.fetch = originalFetch })

function chain(change = {}) {
  const state = { chainId: 8453, status: '0x1', token: USDC, from: buyer, to: RECIPIENT, units: priceFor(buyer),
    time: paid, now: paid + 120, block: 1000, safe: 1100, canonical: blockHash, logs: 1, found: true, ...change }
  const log = index => ({ address: state.token, topics: [TRANSFER, topic(state.from), topic(state.to)],
    data: '0x' + state.units.toString(16).padStart(64, '0'), blockNumber: hex(state.block), blockHash,
    transactionHash: hash, logIndex: hex(index), removed: false })
  const block = (number, timestamp, id) => ({ number: hex(number), timestamp: hex(timestamp), hash: id })
  const answers = {
    eth_chainId: () => hex(state.chainId),
    eth_getTransactionReceipt: () => state.found ? { transactionHash: hash, status: state.status, blockHash,
      blockNumber: hex(state.block), logs: Array.from({ length: state.logs }, (_, index) => log(index)) } : null,
    eth_getBlockByNumber: ([tag]) => tag === 'latest' ? block(state.block + 600, state.now, '0x' + 'c'.repeat(64)) :
      tag === 'safe' ? block(state.safe, state.time + 60, '0x' + 'd'.repeat(64)) : block(state.block, state.time, state.canonical)
  }
  globalThis.fetch = async (url, { body }) => {
    const { id, method, params } = JSON.parse(body)
    if (method === 'eth_getTransactionReceipt' && state.archive) {
      return new Response(JSON.stringify({ error: { code: -32602, message: 'Archive requests require a personal token.' } }), { status: 403 })
    }
    return new Response(JSON.stringify({ jsonrpc: '2.0', id, result: answers[method](params) }))
  }
}

async function verify(change, payer = buyer) {
  chain(change)
  const { readReceipt } = await import('./base.mjs?copy=' + copy++)
  return validatePass(await readReceipt(hash), payer)
}

test('an exact settled payment opens a 24 hour pass', async () => {
  assert.deepEqual(await verify(), { expires: paid + DAY, hash, payer: buyer })
  assert.equal((await verify({ now: paid + DAY - 1 })).expires, paid + DAY)
})

for (const [name, change, pattern, payer] of [
  ['another chain', { chainId: 1 }, /chain ID/],
  ['an unknown transaction', { found: false }, /No receipt/],
  ['a pending transaction the RPC answers with 403', { archive: true }, /No receipt/],
  ['a reverted transaction', { status: '0x0' }, /failed onchain/],
  ['an unsettled block', { safe: 999 }, /not settled/],
  ['a reorganized block', { canonical: '0x' + 'e'.repeat(64) }, /canonical/],
  ['another token', { token: stranger }, /No exact/],
  ['another recipient', { to: stranger }, /No exact/],
  ['one unit too little', { units: priceFor(buyer) - 1n }, /No exact/],
  ['one unit too much', { units: priceFor(buyer) + 1n }, /No exact/],
  ['a rounded amount', { units: 1000000n }, /No exact/],
  ['another payer', {}, /No exact/, stranger],
  ['two matching transfers', { logs: 2 }, /No exact/],
  ['a payment older than Tillday', { time: STARTED - 1, now: STARTED + 60 }, /No exact/],
  ['an expired pass', { now: paid + DAY }, /ended 24 hours/]
]) {
  test('payment check rejects ' + name, () => assert.rejects(verify(change, payer), pattern))
}

test('the price is above 1 USDC and at most 1.009999 USDC', () => {
  for (let value = 1n; value < 20000n; value++) {
    const price = priceFor('0x' + value.toString(16).padStart(40, '0'))
    assert.ok(price > 1000000n && price < 1010000n)
  }
  assert.throws(() => priceFor(RECIPIENT), /cannot buy/)
})

test('exports neutralize formulas and markup', () => {
  const start = STARTED - STARTED % DAY
  const row = { from: '=cmd|"x"', to: buyer, units: 5n, hash: '<img src=x>', index: 0, time: start + 1, block: 1 }
  const report = buildReport(buyer, start, { rows: [row], through: start + DAY - 1 })
  assert.match(exportCsv(report), /"'=cmd\|""x"""/)
  assert.match(exportPrint(report), /&lt;img src=x&gt;/)
  assert.doesNotMatch(exportPrint(report), /<img/)
})

test('the sample flags only the large outgoing transfer', () => {
  const report = sampleReport(STARTED - STARTED % DAY)
  assert.equal(report.net, 19000000n)
  assert.deepEqual(report.flagged.map(entry => entry.hash), ['demo-invoice'])
  assert.match(report.flagged[0].reason, /17\.1x/)
})

test('counterparty frequency uses the median per counterparty', () => {
  const start = STARTED - STARTED % DAY
  const peer = index => '0x' + index.toString(16).padStart(40, '0')
  const rows = Array.from({ length: 40 }, (_, index) => ({ from: peer(index < 30 ? 1 : index), to: buyer,
    units: index === 5 ? 900000000n : 1000000n, hash: 'row-' + index, index, time: start + index * 60, block: index }))
  const report = buildReport(buyer, start, { rows, through: start + DAY - 1 })
  assert.match(report.flagged.find(entry => entry.hash === 'row-5').reason, /high counterparty frequency \(30 transfers vs day median 1\)/)
})
