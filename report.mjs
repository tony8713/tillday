import { analyzeDay } from './analysis.mjs'
import { DAY, usdc } from './checkout.mjs'
import { USDC } from './base.mjs'

export function utc(time) {
  return new Date(time * 1000).toISOString().slice(0, 19).replace('T', ' ')
}

export function short(address) {
  return address.length > 16 ? address.slice(0, 7) + '…' + address.slice(-5) : address
}

export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character])
}

export function buildReport(wallet, start, { rows, through }, sample = false) {
  const analysis = analyzeDay(wallet, rows)
  const flagged = analysis.entries.filter(entry => entry.flagged).sort((left, right) => right.score - left.score)
  const totals = new Map()
  for (const row of analysis.entries) {
    const current = totals.get(row.peer) ?? { peer: row.peer, incoming: 0n, outgoing: 0n, count: 0 }
    current[row.direction === 'in' ? 'incoming' : 'outgoing'] += row.units
    current.count++
    totals.set(row.peer, current)
  }
  const peers = Array.from(totals.values()).sort((left, right) => {
    const difference = (right.incoming + right.outgoing) - (left.incoming + left.outgoing)
    return difference < 0n ? -1 : difference > 0n ? 1 : left.peer.localeCompare(right.peer)
  })
  return { wallet, start, through, sample, ...analysis, flagged, peers }
}

export function sampleReport(start) {
  const wallet = 'demo-agent'
  const rows = Array.from({ length: 24 }, (_, index) => ({
    time: start + 28800 + index * 1200,
    block: 1000 + index,
    index: 0,
    from: 'client-' + (index % 4 + 1),
    to: wallet,
    hash: 'demo-receipt-' + (index + 1),
    units: [2500000n, 3000000n, 2750000n][index % 3]
  }))
  rows.push({ time: start + 80700, block: 2000, index: 1, from: wallet, to: 'vendor-1',
    hash: 'demo-invoice', units: 47000000n })
  return buildReport(wallet, start, { rows, through: start + DAY - 1 }, true)
}

export function observation(report) {
  if (!report.entries.length) return 'No nonzero transfers with another address in this window.'
  if (!report.enabled) return 'Totals only. Local scoring needs at least eight transfers with some variation.'
  if (!report.flagged.length) return 'Nothing crossed the model threshold. This does not certify the transfers.'
  return 'Check the counterparty and match each flagged transfer to an invoice or receipt.'
}

export function exportCsv(report) {
  const header = ['source', 'wallet', 'timestamp_utc', 'direction', 'usdc', 'counterparty', 'tx_hash',
    'log_index', 'block', 'anomaly_score', 'review', 'observation', 'category', 'invoice_id']
  const values = report.entries.map(entry => [
    report.sample ? 'synthetic' : 'base:8453', report.wallet, utc(entry.time), entry.direction,
    usdc(entry.units, false), entry.peer, entry.hash, entry.index, entry.block, entry.score ?? '',
    entry.flagged ? 'yes' : 'no', entry.reason, '', ''
  ])
  const field = value => '"' + String(value).replace(/^[=+@\-\t\r\n]/, "'$&").replaceAll('"', '""') + '"'
  return [header, ...values].map(row => row.map(field).join(',')).join('\r\n') + '\r\n'
}

export function exportJson(report) {
  const data = { schema: 'tillday/1', network: report.sample ? 'synthetic' : 'eip155:8453',
    token: report.sample ? null : USDC, decimals: 6, amounts: 'integer micro-USDC strings', times: 'Unix seconds UTC',
    model: report.enabled ? 'isolation-forest-80' : null, ...report }
  return JSON.stringify(data, (key, value) => typeof value === 'bigint' ? value.toString() : value, 2)
}

export function exportPrint(report) {
  const safe = escapeHtml
  const prefix = report.sample ? 'SAMPLE / SYNTHETIC' : 'BASE / NATIVE USDC'
  const marked = report.flagged.map(entry =>
    '<li><b>' + utc(entry.time).slice(11) + ' · ' + usdc(entry.units) + ' ' + entry.direction + '</b><br>' +
    safe(entry.reason) + '.</li>').join('')
  const peers = report.peers.map(peer =>
    '<tr><td><code>' + safe(peer.peer) + '</code></td><td>' + peer.count + '</td><td>' +
    usdc(peer.incoming) + '</td><td>' + usdc(peer.outgoing) + '</td></tr>').join('')
  const rows = report.entries.map(entry => {
    const source = report.sample ? safe(entry.hash) : '<a href="https://basescan.org/tx/' + safe(entry.hash) +
      '" rel="noreferrer">' + safe(short(entry.hash)) + '</a>'
    return '<tr><td>' + utc(entry.time).slice(11) + '</td><td>' + safe(short(entry.peer)) +
      '</td><td>' + entry.direction + '</td><td>' + usdc(entry.units) + '</td><td>' + source +
      ' #' + entry.index + '</td><td>' + (entry.flagged ? 'Check' : '') + '</td></tr>'
  }).join('')
  return `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'">
<title>Tillday · ${utc(report.start).slice(0,10)} · ${prefix}</title>
<style>
*{box-sizing:border-box}body{max-width:950px;margin:32px auto;padding:0 18px;color:#152e28;font:15px/1.5 system-ui,sans-serif}
header{display:flex;justify-content:space-between;align-items:center;border-bottom:3px solid;padding-bottom:14px}
strong,h1,h2{letter-spacing:-.04em}strong{font-size:25px}h1{font-size:44px;line-height:1.08;margin:20px 0 0}
h2{break-after:avoid;margin:25px 0 8px}p,li,code{overflow-wrap:anywhere}li{margin:10px 0;break-inside:avoid}
section{display:flex;gap:10px;flex-wrap:wrap;margin:24px 0}section div{flex:1;min-width:150px;padding:14px;border:1px solid #adbbb6;border-radius:12px}
section b{display:block;font-size:22px;overflow-wrap:anywhere}article{overflow-x:auto}table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}
th,td{border-bottom:1px solid #ccd5d1;padding:7px;text-align:left;white-space:nowrap;font-size:13px}
tr{break-inside:avoid}th,small,footer{color:#456559}a{color:#006149}footer{font-size:12px;border-top:1px solid;margin-top:24px;padding:14px 0}
@media print{body{margin:0;padding:0;font-size:10pt}article{overflow:visible}th,td{font-size:8pt;padding:3px}section b{font-size:14pt}a{color:inherit}}
</style><header><strong>Tillday</strong><small>${prefix}</small></header>
<h1>${utc(report.start).slice(0,10)}</h1><p><code>${safe(report.wallet)}</code><br>
00:00:00 to ${utc(report.through).slice(11)} UTC · ${report.through === report.start + DAY - 1 ? 'Full day' : 'Partial day'}</p>
<section><div>Received<b>${usdc(report.incoming)}</b>${report.inCount} in</div>
<div>Sent<b>${usdc(report.outgoing)}</b>${report.outCount} out</div>
<div>Net flow<b>${usdc(report.net)}</b>USDC</div></section>
<h2>Review queue</h2><p>${safe(observation(report))}</p>${marked ? '<ol>' + marked + '</ol>' : ''}
<h2>Counterparties</h2><article><table><thead><tr><th>Address</th><th>Transfers</th><th>In</th><th>Out</th></tr></thead>
<tbody>${peers}</tbody></table></article><h2>Transfer register</h2><article><table><thead>
<tr><th>Time UTC</th><th>Peer</th><th>Flow</th><th>USDC</th><th>Receipt #log</th><th>Review</th></tr></thead>
<tbody>${rows}</tbody></table></article><footer>
${report.sample ? 'Illustration only. No real payments or customers.' : 'PublicNode · Base chain 8453 · USDC ' + USDC + '.'}
Self-transfers and zero values excluded. Transfers are not necessarily sales or costs.
A statistical outlier check (isolation forest) compares amount, timing, direction and counterparty frequency within this window when enough data exists.
Review flags indicate unusual patterns, not fraud. This is not an audited statement. Created with Tillday by Tony.</footer></html>`
}
