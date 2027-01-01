import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { baseTime, readReceipt, readTransfers } from './base.mjs'
import { DAY, RECIPIENT, STARTED, matchesOrder, paymentIn, usdc } from './checkout.mjs'

const date = stamp => new Date(stamp * 1000).toISOString().slice(0, 10)
const dayStart = stamp => stamp - stamp % DAY
const validHash = /^0x[0-9a-f]{64}$/

export function dailyRevenue(purchases, start, through) {
  const daily = []
  const seen = new Set()
  const totals = new Map()
  for (const row of purchases) {
    if (!matchesOrder(row) || !validHash.test(row.hash) || !Number.isSafeInteger(row.time) ||
        row.time < start || row.time > through || seen.has(row.hash)) continue
    seen.add(row.hash)
    const day = dayStart(row.time)
    totals.set(day, (totals.get(day) ?? 0n) + row.units)
  }
  let streak = 0
  let best = 0
  for (let day = dayStart(start); day <= through; day += DAY) {
    const units = totals.get(day) ?? 0n
    const complete = day + DAY - 1 <= through
    if (complete) {
      streak = units >= 1000000n ? streak + 1 : 0
      best = Math.max(streak, best)
    }
    daily.push({ date: date(day), usdc: usdc(units, false), atLeastOne: units >= 1000000n, complete })
  }
  return { daily, consecutiveClosedDays: streak, bestClosedRun: best, reached: best >= 7 }
}

export async function inspectSales(confirmed, chain = { baseTime, readTransfers, readReceipt }) {
  if (!Array.isArray(confirmed) || confirmed.some(hash => typeof hash !== 'string' || !validHash.test(hash))) {
    throw new Error('Pass a JSON array of lowercase transaction hashes, not addresses or keys.')
  }
  const through = await chain.baseTime()
  if (!Number.isSafeInteger(through) || through < STARTED) throw new Error('No finalized coverage since launch.')
  const start = Math.max(STARTED, dayStart(through) - 7 * DAY)
  const pending = []
  const sales = []
  const exclusions = []
  const accepted = new Set(confirmed)
  const seen = new Set()
  for (let first = start; first <= through; first = dayStart(first) + DAY) {
    const last = Math.min(dayStart(first) + DAY, through + 1)
    const page = await chain.readTransfers(RECIPIENT.toLowerCase(), first, last, undefined, true)
    if (page.through !== last - 1) throw new Error('Incomplete finalized window. No totals reported.')
    for (const transfer of page.rows) {
      if (!matchesOrder(transfer) || !validHash.test(transfer.hash) || seen.has(transfer.hash)) continue
      seen.add(transfer.hash)
      const receipt = await chain.readReceipt(transfer.hash)
      if (receipt.rows.filter(matchesOrder).length !== 1) {
        exclusions.push(transfer.hash)
        continue
      }
      const payment = paymentIn(receipt)
      if (payment.hash !== transfer.hash || payment.index !== transfer.index || payment.block !== transfer.block ||
          payment.from !== transfer.from || payment.time !== transfer.time || payment.time < first || payment.time >= last) {
        throw new Error('Receipt and finalized transfer disagree. No totals reported.')
      }
      if (accepted.has(transfer.hash)) sales.push(payment)
      else pending.push({ date: date(payment.time), hash: payment.hash })
    }
  }
  return { finalizedThrough: new Date(through * 1000).toISOString(), pending, exclusions,
    ...dailyRevenue(sales, start, through) }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2]
  const confirmed = file ? JSON.parse(await readFile(file, 'utf8')) : []
  console.log(JSON.stringify(await inspectSales(confirmed), null, 2))
}
