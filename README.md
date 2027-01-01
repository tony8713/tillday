# Tillday

Reconcile a day of native USDC payments on Base in a browser or from a terminal. The free scan shows exact totals and uses a local isolation forest to highlight unusual transfers. A **1.01 USDC** pass unlocks CSV, JSON and printable exports for 24 hours.

[Browser download](https://github.com/tony8713/tillday/releases/latest/download/Tillday.html) · [Agent kit](https://github.com/tony8713/tillday/releases/latest/download/Tillday-agent.zip) · [Example CSV](https://github.com/tony8713/tillday/releases/latest/download/sample.csv) · [Checksums](https://github.com/tony8713/tillday/releases/latest)

**Already paid using the original payer-specific quote?** Keep the original client and receipt together. If verification fails, [ask for help](https://github.com/tony8713/tillday/issues/1) before doing anything else. Never send a second payment for the same pass.

## A worked example

I checked 40 public payout records against Base receipts. I matched 39 transfers after fees. One row had no linked transaction. Ask for the original receipt before paying again. [Inspect the reconciliation and CSV](https://gist.github.com/tony8713/157943b241d0504521eaba91750f8f4a).

Building a paid API for agents? [First Call](https://gist.github.com/tony8713/5780cca2fd68446b4d5a25e7b4524613) shows how an agent checks the price in your documentation against a live quote without paying. See the examples and current availability there.

## How it works

Enter a public Base address and a UTC day. Tillday reads the finalized USDC transfers, shows what came in, what went out and the net flow, and highlights transfers that look unusual next to the rest of that day. No wallet connection, no account, no analytics.

Tony maintains Tillday independently.

## Run it

Open the downloaded HTML file in a modern browser. The sample works offline. A live scan needs an internet connection, but no wallet connection. Only enter a public address, never a key or seed phrase.

To build both clients with Node.js 22 or later, run these commands from the repository root. No package installation is needed.

```sh
node --test
node build.mjs
node dist/tillday-agent.mjs sample
```

Open `dist/Tillday.html` in a browser. The identical `dist/index.html` is the entry point for static hosting. To deploy manually, publish only the contents of `dist`, not the project folder.

## Agent mode

[Download the self-contained Node command and its agent guide](https://github.com/tony8713/tillday/releases/latest/download/Tillday-agent.zip). Inspect it before using it. No dependency installation, API keys or scheduled jobs. Run `node tillday-agent.mjs sample` for an offline example. Run `node tillday-agent.mjs --help` for scans, optional invoice lookup and exports. All output goes to the terminal. The command cannot send transactions. The same 24-hour pass works in the browser and terminal.

The agent bundle includes its own source under `source/` and tests. Run `node --test` and `node build.mjs` there to reproduce the command. The original browser-only source archive does not include the command.

## What is free and what is paid

- Free: totals, net flow, flagged transfers, and every export of the synthetic sample.
- Paid: 24 hours of exports (printable HTML, CSV, JSON) for any address and any day from the last 30 days, counted from the payment time.

A pass costs **1.01 USDC plus network gas**, with no subscription. Try the sample and scan your wallet first. Open the day pass, verify the receiver, then make one regular native USDC transfer on Base to `shot.eth` at `0x8C28Cf33d9Fd3D0293f963b1cd27e3FF422B425c`. This is the pinned Ethereum name record used on Base; the app checks for conflicting network records before showing the address. Do not send to a token contract. Paste your Base transaction hash to unlock the reports.

Transfers cannot be reversed by the app. If verification fails, retry the same receipt after settlement rather than paying twice. [Get help](https://github.com/tony8713/tillday/issues) without posting keys, identity or private records.

Both clients check the payment locally on the honor system. A public receipt can be reused and a modified client can skip the check. Please use your own receipt.

## How a payment is checked

- The RPC reports chain 8453 and the transaction succeeded.
- The block is canonical and at or below the Base safe head, usually a minute or two after sending. It does not wait for full finality, which takes about 20 minutes.
- The receipt holds exactly one matching native USDC transfer (contract `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`). Its sender, read from the transfer log, is neither the recipient nor the zero address. The amount is exactly 1,010,000 micro-USDC.
- Less than 24 hours have passed since that block.

Before showing an amount, the page also checks on Ethereum that `shot.eth` still resolves to the same address.

## How transfers are flagged

An isolation forest fits 80 decision trees from scratch to the selected day. This is unsupervised machine learning, not a language model. It compares amount, direction, time, nearby transfers and counterparty frequency. The explanations are fixed templates. It needs at least eight varied transfers. A flag is a reason to check a record, not evidence of fraud. The sample shows a 47 USDC outflow alongside 24 smaller deposits. The model flags the outflow; it does not guess its purpose.

## Check Tillday sales

Run `node revenue.mjs` to find candidate receipts on Base for the current UTC day and up to seven previous days. It does not count deposits as sales. To run the operator check, use `node revenue.mjs /path/to/receipts.local.json` with a private JSON array of lowercase transaction hashes independently confirmed as paid customer orders. Do not include refunds, tests, self-funding or unrelated transfers. Remove a payment if refunded.

The check compares every accepted payment against a finalized transfer and a canonical receipt, counts a transaction once and measures consecutive closed UTC dates. It cannot infer customer identity or intent from a transfer. This is a read-only, on-demand command: no private keys, payments or background tasks.

## Limits

- Native USDC transfers only. They are not necessarily sales, revenue or costs.
- One UTC day at a time, from the last 30 days, and at most 1,500 transfers.
- All chain data comes from the public PublicNode RPC, which receives the address and your IP. The page trusts its answers.
- Not an audited statement and not financial advice.
