export const RECIPIENT = '0x8C28Cf33d9Fd3D0293f963b1cd27e3FF422B425c'
export const STARTED = 1798728527
export const DAY = 86400
export const PRICE = 1010000n

export function normalizeAddress(value) {
  const address = value.trim().toLowerCase()
  if (!/^0x[0-9a-f]{40}$/.test(address) || !BigInt(address)) {
    throw new Error('Enter a full, nonzero Base address starting with 0x.')
  }
  return address
}

export function usdc(units, grouped = true) {
  const absolute = units < 0n ? -units : units
  const whole = absolute / 1000000n
  const decimal = (absolute % 1000000n).toString().padStart(6, '0')
  const fraction = decimal.replace(/0+$/, '').padEnd(2, '0')
  return (units < 0n ? '-' : '') + (grouped ? whole.toLocaleString('en-US') : whole.toString()) + '.' + fraction
}

export function matchesOrder(row) {
  return row.to === RECIPIENT.toLowerCase() && row.from !== row.to &&
    /^0x[0-9a-f]{40}$/.test(row.from) && BigInt(row.from) !== 0n &&
    row.time >= STARTED && row.units === PRICE
}

export function paymentIn(receipt) {
  const payments = receipt.rows.filter(matchesOrder)
  if (payments.length !== 1) {
    throw new Error('No exact, unique Tillday payment in this transaction. Check the network and transaction hash. Do not pay again.')
  }
  if (!Number.isSafeInteger(receipt.time) || !Number.isSafeInteger(receipt.now) ||
    receipt.time !== payments[0].time || receipt.now < receipt.time) {
    throw new Error('The payment time could not be verified.')
  }
  return payments[0]
}

export function validatePass(receipt) {
  const payment = paymentIn(receipt)
  const expires = receipt.time + DAY
  if (receipt.now >= expires) throw new Error('That pass ended 24 hours after payment. A new pass needs a new payment.')
  return { expires, hash: payment.hash, payer: payment.from }
}

export async function verifyRecipient() {
  const registry = '0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e'
  const node = '847efae67f09c83f68432c50fdff74644eee625b545fe9ad0b7fffe1c363b9fe'
  const rpc = async (method, params) => {
    const response = await fetch('https://ethereum-rpc.publicnode.com', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: AbortSignal.timeout(12000),
      credentials: 'omit',
      referrerPolicy: 'no-referrer'
    })
    if (!response.ok) throw new Error('ENS lookup is unavailable.')
    const data = await response.json()
    if (data.error || typeof data.result !== 'string') throw new Error('Could not verify the receiving address.')
    return data.result.toLowerCase()
  }
  const decode = value => {
    if (!/^0x0{24}[0-9a-f]{40}$/.test(value)) throw new Error('Invalid ENS response.')
    return normalizeAddress('0x' + value.slice(-40))
  }
  if (await rpc('eth_chainId', []) !== '0x1') throw new Error('Unexpected ENS network.')
  const block = await rpc('eth_blockNumber', [])
  const call = (to, data) => rpc('eth_call', [{ to, data }, block])
  const resolver = decode(await call(registry, '0x0178b8bf' + node))
  const address = decode(await call(resolver, '0x3b3b57de' + node))
  const word = numeric => numeric.toString(16).padStart(64, '0')
  if (address !== RECIPIENT.toLowerCase()) throw new Error('The receiving name changed. Do not pay.')
  for (const coin of [0x80002105, 0x80000000]) {
    const data = await call(resolver, '0xf1cb7e06' + node + word(coin))
    const empty = '0x' + word(32) + word(0)
    const match = '0x' + word(32) + word(20) + address.slice(2).padEnd(64, '0')
    if (data !== empty && data !== match) throw new Error('The Base receiving address cannot be confirmed. Do not pay.')
  }
  return RECIPIENT
}
