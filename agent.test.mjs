import assert from 'node:assert/strict'
import { test } from 'node:test'
import { agentRun } from './agent.mjs'
import { RECIPIENT } from './checkout.mjs'

const address = '0x' + '41'.repeat(20)
const peer = '0x' + '38'.repeat(20)
const hash = '0x' + 'bc'.repeat(32)
const day = new Date(Date.now() - 86400000).toISOString().slice(0,10)
const now = Math.floor(Date.now() / 1000)
const row = { from: peer, to: address, units: 1083750n, time: Date.parse(day + 'T03:00:00Z') / 1000, hash, block: 1, index: 2 }
const api = {
  readTransfers: async () => ({ rows: [row], through: row.time }),
  readReceipt: async () => ({ rows: [{ ...row, time: now - 90, to: RECIPIENT.toLowerCase(), units: 1010000n }], now, time: now - 90 })
}

test('sample runs without a network or receipt and is marked synthetic', async () => {
  const sample = JSON.parse(await agentRun(['sample'], {}))
  assert.equal(sample.sample, true)
  assert.equal(sample.flagged.length, 1)
  assert.equal(sample.netFlowUsdc, '19.00')
})

test('summary excludes raw ledger and reports exact USDC, not estimated revenue', async () => {
  const summary = JSON.parse(await agentRun(['scan', address, day], api))
  assert.equal(summary.netFlowUsdc, '1.08375')
  assert.equal(Object.hasOwn(summary, 'entries'), false)
  assert.equal(summary.model, null)
  assert.equal(summary.partial, true)
})

test('agent invoice fails closed if the destination cannot be verified', async () => {
  await assert.rejects(agentRun(['invoice'], { verifyRecipient: async () => { throw new Error('unavailable') } }), /unavailable/)
})

test('export requires a matching receipt, including its transaction hash', async () => {
  const command = ['export', address, day, hash, 'json']
  const report = JSON.parse(await agentRun(command, api))
  assert.equal(report.entries[0].units, '1083750')
  await assert.rejects(agentRun([...command.slice(0,3), '0x' + 'de'.repeat(32), 'json'], api), /mismatch/)
  await assert.rejects(agentRun(command, { ...api, readReceipt: async () => ({ rows: [], now }) }), /No exact/)
})

test('agent rejects impossible dates and unsupported formats before network access', async () => {
  await assert.rejects(agentRun(['scan', address, '2100-02-31'], {}), /valid UTC date/)
  await assert.rejects(agentRun(['export', address, day, hash, 'constructor'], {}), /read-only/)
})
