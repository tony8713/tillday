# Tillday

A free daily cash-flow check for native USDC on Base, in one HTML file.

Enter a public Base address and a UTC day. Tillday reads the finalized USDC transfers, shows what came in, what went out and the net flow, and highlights transfers that look unusual next to the rest of that day. No wallet connection, no account, no analytics.

Tillday is an independent project. It is not an official Snapshot, Base or Circle product.

## Run it

There is no hosted version yet. You need Node.js 22 or later and no packages.

```sh
git clone https://github.com/tony8713/tillday
cd tillday
node --test
node build.mjs
```

Then open `dist/Tillday.html` in a browser. The page works from disk or from any static host.

## What is free and what is paid

- Free: totals, net flow, flagged transfers, and every export of the synthetic sample.
- Paid: 24 hours of exports (printable HTML, CSV, JSON) for any address and any day from the last 30 days, counted from the payment time.

A pass costs 1 USDC plus a payer reference below 0.01 USDC, and Base gas. It is one native USDC transfer on Base to `shot.eth`, `0x8C28Cf33d9Fd3D0293f963b1cd27e3FF422B425c`. There is no recurring charge and no refund. Try the free scan and the sample exports before paying.

The payment check runs in the browser. It is an honor system, not access control: anyone can bypass it, and anyone who knows a public receipt can reuse it.

## How a payment is checked

- The RPC reports chain 8453 and the transaction succeeded.
- The block is canonical and at or below the Base safe head, usually a minute or two after sending. It does not wait for full finality, which takes about 20 minutes.
- The receipt holds exactly one transfer of native USDC, `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`, from the stated payer to the recipient, for the exact amount.
- Less than 24 hours have passed since that block.

Before showing an amount, the page also checks on Ethereum that `shot.eth` still resolves to the same address.

## How transfers are flagged

This is statistics, not a language model or a pretrained model. An isolation forest, a standard outlier detection method, fits 80 small trees from scratch to the selected day. It compares amount, direction, time, nearby transfers and counterparty frequency. The explanations are fixed templates. It needs at least eight varied transfers. A flag is a reason to check a record, not evidence of fraud.

## Limits

- Native USDC transfers only. They are not necessarily sales, revenue or costs.
- One UTC day at a time, from the last 30 days, and at most 1,500 transfers.
- All chain data comes from the public PublicNode RPC, which receives the address and your IP. The page trusts its answers.
- Not an audited statement and not financial advice.
