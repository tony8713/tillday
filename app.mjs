import { readReceipt, readTransfers } from './base.mjs'
import { DAY, normalizeAddress, priceFor, usdc, validatePass, verifyRecipient } from './checkout.mjs'
import { buildReport, exportCsv, exportJson, exportPrint, observation, sampleReport, short, utc } from './report.mjs'

const byId = name => document.getElementById(name)
const seconds = () => Math.floor(Date.now() / 1000)
const plural = (count, word) => count + ' ' + word + (count === 1 ? '' : 's')
const dateKey = time => utc(time).slice(0, 10)
const wallet = byId('wallet')
const day = byId('day')
const payer = byId('payer')
const receipt = byId('receipt')
let lastReport = null
let pass = null
let busy = false
let invoiceVersion = 0

day.min = dateKey(seconds() - 30 * DAY)
day.max = dateKey(seconds())
day.value = dateKey(seconds() - DAY)

function message(target, text = '', error = false) {
  byId(target).textContent = text
  byId(target).classList.toggle('error', error)
}

function sentence(text) {
  return /[.!?]$/.test(text) ? text : text + '.'
}

function make(tag, text = '', className = '') {
  const node = document.createElement(tag)
  node.textContent = text
  node.className = className
  return node
}

function markBusy(state) {
  busy = state
  for (const button of document.querySelectorAll('button')) button.disabled = state
  for (const control of [wallet, day, payer, receipt]) control.readOnly = state
}

function metric(label, amount, detail) {
  const node = make('div', '', 'metric')
  node.append(make('span', label), make('b', usdc(amount)), make('small', detail))
  return node
}

function displayAccess() {
  const report = lastReport
  const unlocked = Boolean(pass && pass.expires > seconds())
  byId('offer').hidden = !report.entries.length
  byId('downloads').hidden = !report.sample && !unlocked
  byId('unlock').hidden = report.sample || unlocked
  byId('summary').textContent = report.sample
    ? 'Try each export for free. The sample contains only synthetic data.'
    : 'Printable HTML report, transfer CSV and JSON for the selected day.'
  byId('pass-state').textContent = report.sample ? '' : unlocked
    ? 'Pass active until ' + utc(pass.expires) + ' UTC. Keep your payment hash to restore it.'
    : '24 hours of exports · 1 USDC plus a reference under 0.01 USDC and network gas · no refunds. Already paid? Restore here.'
}

function hideInvoice() {
  invoiceVersion++
  byId('invoice').hidden = true
  byId('receiver').textContent = ''
  byId('amount').textContent = ''
  message('payment-status')
  message('verify-status')
}

function present(report) {
  lastReport = report
  byId('kind').textContent = report.sample ? 'SYNTHETIC SAMPLE · NOT REAL TRANSFERS' : 'BASE · FINALIZED TRANSFERS'
  byId('period').textContent = dateKey(report.start) + ' · USDC'
  byId('scope').textContent = report.wallet + ' · ' +
    (report.through === report.start + DAY - 1 ? 'Full day UTC' : 'Partial day through ' + utc(report.through).slice(11) + ' UTC')
  byId('totals').replaceChildren(
    metric('Received', report.incoming, plural(report.inCount, 'transfer') + ' · ' + plural(report.senders, 'sender')),
    metric('Sent', report.outgoing, plural(report.outCount, 'transfer') + ' · ' + plural(report.receivers, 'recipient')),
    metric('Net flow', report.net, 'Not a measure of profit')
  )
  const insights = byId('insights')
  const summary = !report.enabled ? 'Daily review' :
    report.flagged.length ? report.flagged.length + ' to review' : 'No model flags'
  insights.replaceChildren(make('h3', summary), make('p', observation(report)))
  for (const row of report.flagged) {
    const line = make('div', '', 'flag')
    const label = usdc(row.units) + ' USDC ' + (row.direction === 'in' ? 'from ' : 'to ') + short(row.peer)
    line.append(make('strong', label), make('p', row.reason + '.'))
    if (!report.sample) {
      const link = make('a', 'View transfer on BaseScan ↗')
      link.href = 'https://basescan.org/tx/' + row.hash
      link.rel = 'noreferrer'
      link.target = '_blank'
      line.append(link)
    }
    insights.append(line)
  }
  byId('notice').textContent = 'Zero and self-transfers omitted. A flag is a reason to check a record, not evidence of fraud.'
  byId('checkout').hidden = true
  hideInvoice()
  displayAccess()
  byId('results').hidden = false
  byId('results').focus({ preventScroll: true })
  byId('results').scrollIntoView({ block: 'start' })
}

function clearView() {
  lastReport = null
  hideInvoice()
  byId('results').hidden = true
  byId('checkout').hidden = true
  message('status')
}

byId('scan').addEventListener('submit', async event => {
  event.preventDefault()
  if (busy) return
  clearView()
  markBusy(true)
  const progress = byId('progress')
  try {
    const address = normalizeAddress(wallet.value)
    const start = Date.parse(day.value + 'T00:00:00Z') / 1000
    if (!Number.isSafeInteger(start) || start > seconds()) throw new Error('Pick a UTC day that has started.')
    progress.hidden = false
    message('status', 'Checking finalized transfers on Base…')
    const data = await readTransfers(address, start, start + DAY, fraction => { progress.value = fraction })
    const report = buildReport(address, start, data)
    message('status', 'Scan complete · ' + plural(report.entries.length, 'included transfer') + '.')
    present(report)
  } catch (error) {
    message('status', 'Scan not completed. ' + sentence(error.message) + ' No payment is needed.', true)
  } finally {
    progress.hidden = true
    markBusy(false)
  }
})

for (const control of [wallet, day]) control.addEventListener('input', clearView)
day.addEventListener('focus', () => { day.max = dateKey(seconds()) })
for (const id of ['sample', 'preview']) {
  byId(id).addEventListener('click', () => {
    clearView()
    const yesterday = Math.floor(seconds() / DAY) * DAY - DAY
    present(sampleReport(yesterday))
  })
}
byId('reset').addEventListener('click', () => {
  clearView()
  wallet.focus()
  byId('start').scrollIntoView()
})

byId('unlock').addEventListener('click', () => {
  if (!lastReport || lastReport.sample || !lastReport.entries.length) return
  byId('checkout').hidden = false
  byId('checkout').scrollIntoView({ block: 'start' })
  payer.focus({ preventScroll: true })
})

payer.addEventListener('input', hideInvoice)
receipt.addEventListener('input', () => message('verify-status'))
byId('quote').addEventListener('submit', async event => {
  event.preventDefault()
  if (busy || !lastReport || lastReport.sample) return
  hideInvoice()
  const version = invoiceVersion
  markBusy(true)
  try {
    const amount = priceFor(payer.value)
    message('payment-status', 'Confirming the receiving name on Ethereum…')
    const receiver = await verifyRecipient()
    if (version !== invoiceVersion) return
    byId('amount').textContent = usdc(amount, false)
    byId('receiver').textContent = receiver
    byId('invoice').hidden = false
    message('payment-status', 'Recipient checked. Send only from ' + short(normalizeAddress(payer.value)) + '.')
  } catch (error) {
    message('payment-status', 'No invoice issued. ' + sentence(error.message) + ' Do not send funds.', true)
  } finally {
    markBusy(false)
  }
})

for (const button of document.querySelectorAll('[data-copy]')) {
  button.addEventListener('click', async () => {
    const content = byId(button.dataset.copy)
    try {
      await navigator.clipboard.writeText(content.textContent)
      message('payment-status', 'Copied. Verify it in your wallet before sending.')
    } catch {
      const selection = window.getSelection()
      selection.selectAllChildren(content)
      message('payment-status', 'Use the copy command on the selected text.')
    }
  })
}

byId('restore').addEventListener('submit', async event => {
  event.preventDefault()
  if (busy || !lastReport || lastReport.sample) return
  markBusy(true)
  try {
    const buyer = normalizeAddress(payer.value)
    const hash = receipt.value.trim().toLowerCase()
    if (!/^0x[0-9a-f]{64}$/.test(hash)) throw new Error('Enter a public Base transaction hash.')
    message('verify-status', 'Checking the transaction on Base…')
    const proof = await readReceipt(hash)
    const activePass = validatePass(proof, buyer)
    if (Math.abs(seconds() - proof.now) > 300) throw new Error('Check your clock or try again when the chain is current.')
    if (activePass.expires <= seconds()) throw new Error('This pass has expired.')
    pass = activePass
    displayAccess()
    byId('checkout').hidden = true
    hideInvoice()
    byId('offer').scrollIntoView({ block: 'center' })
  } catch (error) {
    message('verify-status', sentence(error.message), true)
  } finally {
    markBusy(false)
  }
})

const formats = {
  html: [exportPrint, 'text/html'],
  csv: [exportCsv, 'text/csv'],
  json: [exportJson, 'application/json']
}
for (const button of document.querySelectorAll('[data-file]')) {
  button.addEventListener('click', () => {
    const report = lastReport
    if (!report || !report.entries.length) return
    if (!report.sample && (!pass || pass.expires <= seconds())) {
      displayAccess()
      message('pass-state', 'Pass expired. Your saved reports are still yours.')
      return
    }
    const extension = button.dataset.file
    const [serialize, type] = formats[extension]
    const link = document.createElement('a')
    const tag = report.sample ? 'sample' : report.wallet.slice(0, 10)
    link.download = 'tillday-' + tag + '-' + dateKey(report.start) + '.' + extension
    link.href = URL.createObjectURL(new Blob([serialize(report)], { type: type + ';charset=utf-8' }))
    document.body.append(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(link.href), 60000)
  })
}
