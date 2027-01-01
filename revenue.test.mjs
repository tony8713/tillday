import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DAY, RECIPIENT, STARTED } from './checkout.mjs'
import { dailyRevenue, inspectSales } from './revenue.mjs'

const start = (Math.floor(STARTED / DAY) + 1) * DAY
const payment = index => ({
  hash: '0x' + (index + 1).toString(16).padStart(64, '0'), index: 2, block: 500 + index,
  from: '0x' + '3'.repeat(40), to: RECIPIENT.toLowerCase(), units: 1010000n, time: start + index * DAY
})
const week = Array.from({ length: 7 }, (_, index) => payment(index))
const closed = start + 7 * DAY - 1

test('seven distinct paid dates count only when finalized through the last day', () => {
  assert.equal(dailyRevenue(week, start, closed).reached, true)
  assert.equal(dailyRevenue(week, start, closed - 10).reached, false)
  assert.equal(dailyRevenue(week.map(row => ({ ...row, time: start })), start, closed).bestClosedRun, 1)
  assert.equal(dailyRevenue(week.filter((_, index) => index !== 3), start, closed).bestClosedRun, 3)
})

test('no replay, future transfer, self payment or unrelated deposit counts', () => {
  const first = payment(0)
  const records = [first, { ...first, time: start + DAY }, { ...payment(2), from: first.to },
    { ...payment(3), units: 7000000n }, { ...payment(4), time: start - 1 }, payment(8)]
  const report = dailyRevenue(records, start, closed)
  assert.deepEqual(report.daily.map(row => row.usdc), ['1.01', '0.00', '0.00', '0.00', '0.00', '0.00', '0.00'])
})

function fixture() {
  return {
    baseTime: async () => closed,
    readTransfers: async (address, first, last, progress, inbound) => {
      assert.equal(address, RECIPIENT.toLowerCase())
      assert.equal(inbound, true)
      return { rows: week.filter(row => first <= row.time && row.time < last), through: last - 1 }
    },
    readReceipt: async hash => {
      const found = week.find(row => row.hash === hash)
      return { rows: [found], time: found.time, now: closed }
    }
  }
}

test('unattributed transfers stay out until independently confirmed', async () => {
  const result = await inspectSales([], fixture())
  assert.equal(result.pending.length, 7)
  assert.equal(result.bestClosedRun, 0)
  assert.equal((await inspectSales(week.map(row => row.hash), fixture())).reached, true)
})

test('incomplete coverage or conflicting proof never produces a sales report', async () => {
  await assert.rejects(inspectSales([], { ...fixture(), readTransfers: async () => ({ through: 1, rows: [] }) }), /Incomplete/)
  const altered = async hash => hash === payment(0).hash
    ? { rows: [{ ...payment(0), hash: payment(1).hash }], time: payment(0).time, now: closed }
    : fixture().readReceipt(hash)
  await assert.rejects(inspectSales([], { ...fixture(), readReceipt: altered }), /disagree/)
})
