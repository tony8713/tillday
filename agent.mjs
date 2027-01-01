import { pathToFileURL } from 'node:url'
import { readTransfers, readReceipt, USDC } from './base.mjs'
import { normalizeAddress, usdc, DAY, PRICE, validatePass, verifyRecipient } from './checkout.mjs'
import { sampleReport, buildReport, exportJson, exportPrint, exportCsv, observation, utc } from './report.mjs'

const agentUsage = [
  'Tillday · read-only Base USDC reports. Uses Node.js 22+. No keys or signatures.',
  'node tillday-agent.mjs sample [summary|json|csv|html]',
  'node tillday-agent.mjs scan <public-address> <YYYY-MM-DD>',
  'node tillday-agent.mjs invoice',
  'node tillday-agent.mjs export <public-address> <YYYY-MM-DD> <your-payment-tx-hash> <json|csv|html>',
  'Scan first. Paying is optional and must be done separately by the buyer. No recurring charge.'
].join('\n')

function agentSummary(report) {
  return JSON.stringify({
    schema: 'tillday/summary-1', sample: report.sample, chain: report.sample ? null : 8453,
    wallet: report.wallet, date: utc(report.start).slice(0, 10), throughUtc: utc(report.through),
    partial: report.through < report.start + DAY - 1,
    receivedUsdc: usdc(report.incoming, false), sentUsdc: usdc(report.outgoing, false),
    netFlowUsdc: usdc(report.net, false), transferCount: report.entries.length,
    senders: report.senders, recipients: report.receivers,
    model: report.enabled ? 'isolation-forest-80' : null, review: observation(report),
    flagged: report.flagged.map(row => ({
      timeUtc: utc(row.time), usdc: usdc(row.units, false), flow: row.direction,
      peer: row.peer, hash: row.hash, logIndex: row.index, reason: row.reason
    })),
    caution: 'A transfer is not necessarily a sale or cost. Flags are not evidence of fraud.'
  }, null, 2)
}

export async function agentRun(args, services = { readTransfers, readReceipt, verifyRecipient }) {
  const [action, value, date, hash, format] = args
  const formats = { csv: exportCsv, json: exportJson, html: exportPrint }
  const now = Math.floor(Date.now() / 1000)
  const today = now - now % DAY
  if (!args.length || action === '--help') return agentUsage
  if (action === 'sample' && args.length <= 2) {
    const sample = sampleReport(today - DAY)
    if (!value || value === 'summary') return agentSummary(sample)
    if (Object.hasOwn(formats, value)) return formats[value](sample)
  }
  if (action === 'invoice' && args.length === 1) {
    return JSON.stringify({
      chain: 8453, nativeUsdc: USDC, amountUsdc: usdc(PRICE, false),
      to: await services.verifyRecipient(), name: 'shot.eth', validForHoursFromPayment: 24,
      instructions: 'Information only. No transaction initiated. The human buyer must decide and pay separately in their wallet. Only pay once.'
    }, null, 2)
  }
  const full = action === 'export'
  if (full ? args.length !== 5 || !Object.hasOwn(formats, format) : action !== 'scan' || args.length !== 3) {
    throw new Error(agentUsage)
  }
  const address = normalizeAddress(value)
  const start = Date.parse(date + 'T00:00:00Z') / 1000
  if (!Number.isSafeInteger(start) || utc(start).slice(0,10) !== date || start > today || start < today - 30 * DAY) {
    throw new Error('Choose a valid UTC date in YYYY-MM-DD format within the last 30 days.')
  }
  if (full) {
    if (!/^0x[0-9a-fA-F]{64}$/.test(hash)) throw new Error('Use only your public Base transaction hash.')
    const receipt = await services.readReceipt(hash.toLowerCase())
    const pass = validatePass(receipt)
    if (Math.abs(now - receipt.now) > 300 || pass.expires <= now || pass.hash !== hash.toLowerCase()) {
      throw new Error('Receipt or clock mismatch. Recheck the same payment instead of paying again.')
    }
  }
  const report = buildReport(address, start, await services.readTransfers(address, start, start + DAY))
  if (!full) return agentSummary(report)
  if (!report.entries.length) throw new Error('No transfers for this wallet and day. Scan a different period using the same pass.')
  return formats[format](report)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await agentRun(process.argv.slice(2))
    process.stdout.write(result.endsWith('\n') ? result : result + '\n')
  } catch (error) {
    console.error(JSON.stringify({ error: error.message }))
    process.exitCode = 1
  }
}
