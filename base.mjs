export const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

const baseRpcCore = (() => {
  const rpcUrl = "https://base-rpc.publicnode.com";
  const expectedChainId = 8453;
  const usdcLower = USDC.toLowerCase();
  const transferTopic = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
  const maxRangeSeconds = 86400;
  const maxLogRangeBlocks = 50000;
  const maxTransfers = 1500;
  const maxRequestsPerScan = 120;
  const requestTimeoutMs = 15000;
  const maxRetries = 3;
  const maxClockSkewSeconds = 300;
  const lowercaseAddressPattern = /^0x[0-9a-f]{40}$/;
  const txHashPattern = /^0x[0-9a-fA-F]{64}$/;
  const hexQuantityPattern = /^0x(?:0|[1-9a-fA-F][0-9a-fA-F]*)$/;
  const paddedAddressTopicPattern = /^0x0{24}[0-9a-fA-F]{40}$/;
  const wordHexPattern = /^0x[0-9a-fA-F]{64}$/;

  let nextRpcId = 1;
  let chainCheckPromise = null;

  function sleepMs(durationMs) {
    return new Promise((resolve) => setTimeout(resolve, durationMs));
  }

  function parseHexNumber(hexValue, label) {
    if (typeof hexValue !== "string" || !hexQuantityPattern.test(hexValue)) {
      throw new Error(`Invalid hex number for ${label}`);
    }
    const parsed = Number.parseInt(hexValue, 16);
    if (!Number.isSafeInteger(parsed) || parsed < 0) {
      throw new Error(`Out-of-range hex number for ${label}`);
    }
    return parsed;
  }

  function toHexQuantity(numValue) {
    if (!Number.isSafeInteger(numValue) || numValue < 0) {
      throw new Error("Invalid non-negative integer for hex quantity");
    }
    return "0x" + numValue.toString(16);
  }

  function isRetryableRpcError(errObj) {
    if (!errObj || typeof errObj !== "object") {
      return false;
    }
    const code = errObj.code;
    const msg = typeof errObj.message === "string" ? errObj.message.toLowerCase() : "";
    if (code === -32005 || code === -32016 || code === 429) {
      return true;
    }
    return msg.includes("rate limit") || msg.includes("too many requests") || msg.includes("temporarily unavailable");
  }

  function isRangeOrLimitError(errObj) {
    if (!errObj || typeof errObj !== "object") {
      return false;
    }
    const msg = typeof errObj.message === "string" ? errObj.message.toLowerCase() : "";
    return (
      msg.includes("more than") ||
      msg.includes("response size") ||
      msg.includes("block range") ||
      msg.includes("too large") ||
      msg.includes("limit exceeded")
    );
  }

  async function rpcCall(method, params, budget) {
    if (budget) {
      if (budget.used >= budget.limit) {
        throw new Error(`RPC request limit exceeded (${budget.limit})`);
      }
      budget.used += 1;
    }

    let lastError = null;
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      const controller = new AbortController();
      const timerId = setTimeout(() => controller.abort(), requestTimeoutMs);
      try {
        const response = await fetch(rpcUrl, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: nextRpcId++,
            method,
            params
          }),
          signal: controller.signal
        });

        if (response.status === 429 || response.status === 502 || response.status === 503 || response.status === 504) {
          const retryAfter = response.headers.get("retry-after");
          const retrySeconds = retryAfter ? Number.parseFloat(retryAfter) : Number.NaN;
          const waitMs = Number.isFinite(retrySeconds) && retrySeconds > 0
            ? Math.min(retrySeconds * 1000, 5000)
            : Math.min(400 * (2 ** attempt), 4000);
          lastError = new Error(`RPC HTTP ${response.status} for ${method}`);
          if (attempt < maxRetries) {
            await sleepMs(waitMs);
            continue;
          }
          throw lastError;
        }

        if (!response.ok) {
          const failure = await response.json().catch(() => null);
          if (String(failure?.error?.message).includes("Archive requests")) {
            const historyError = new Error("The public Base RPC keeps about 30 days of history. Pick a more recent day");
            historyError.rpcError = failure.error;
            historyError.outOfHistory = true;
            throw historyError;
          }
          throw new Error(`RPC HTTP ${response.status} for ${method}`);
        }

        let payload;
        try {
          payload = await response.json();
        } catch {
          throw new Error(`Malformed JSON response for ${method}`);
        }

        if (!payload || typeof payload !== "object") {
          throw new Error(`Invalid JSON-RPC payload for ${method}`);
        }

        if (payload.error) {
          const rpcMessage = typeof payload.error.message === "string" ? payload.error.message : "Unknown RPC error";
          const rpcError = new Error(`RPC error (${method}): ${rpcMessage}`);
          rpcError.rpcError = payload.error;
          if (isRetryableRpcError(payload.error) && attempt < maxRetries) {
            lastError = rpcError;
            await sleepMs(Math.min(400 * (2 ** attempt), 4000));
            continue;
          }
          throw rpcError;
        }

        if (!Object.prototype.hasOwnProperty.call(payload, "result")) {
          throw new Error(`Missing JSON-RPC result for ${method}`);
        }

        return payload.result;
      } catch (caughtError) {
        if (caughtError && caughtError.name === "AbortError") {
          lastError = new Error(`RPC timeout after ${requestTimeoutMs}ms for ${method}`);
          if (attempt < maxRetries) {
            await sleepMs(Math.min(400 * (2 ** attempt), 4000));
            continue;
          }
          throw lastError;
        }
        if (caughtError && caughtError.rpcError) {
          throw caughtError;
        }
        lastError = caughtError instanceof Error ? caughtError : new Error(String(caughtError));
        if (attempt < maxRetries && !lastError.message.startsWith("RPC HTTP 4")) {
          await sleepMs(Math.min(400 * (2 ** attempt), 4000));
          continue;
        }
        throw lastError;
      } finally {
        clearTimeout(timerId);
      }
    }

    throw lastError || new Error(`RPC request failed for ${method}`);
  }

  async function ensureBaseChain() {
    if (!chainCheckPromise) {
      chainCheckPromise = (async () => {
        const chainHex = await rpcCall("eth_chainId", [], null);
        const chainId = parseHexNumber(chainHex, "eth_chainId");
        if (chainId !== expectedChainId) {
          throw new Error(`Unexpected chain ID ${chainId}, expected ${expectedChainId}`);
        }
        return true;
      })().catch((caughtError) => {
        chainCheckPromise = null;
        throw caughtError;
      });
    }
    return chainCheckPromise;
  }

  function parseBlockHeader(rawBlock, label) {
    if (!rawBlock || typeof rawBlock !== "object") {
      throw new Error(`Missing block header for ${label}`);
    }
    if (typeof rawBlock.hash !== "string" || !txHashPattern.test(rawBlock.hash)) {
      throw new Error(`Invalid block hash for ${label}`);
    }
    const number = parseHexNumber(rawBlock.number, `${label}.number`);
    const timestamp = parseHexNumber(rawBlock.timestamp, `${label}.timestamp`);
    if (timestamp <= 0) {
      throw new Error(`Invalid block timestamp for ${label}`);
    }
    return {
      number,
      timestamp,
      hash: rawBlock.hash.toLowerCase()
    };
  }

  async function fetchBlockByTag(tag, budget) {
    const rawBlock = await rpcCall("eth_getBlockByNumber", [tag, false], budget);
    return parseBlockHeader(rawBlock, tag);
  }

  async function fetchBlockByNumber(blockNumber, cache, budget) {
    if (cache.has(blockNumber)) {
      return cache.get(blockNumber);
    }
    const rawBlock = await rpcCall("eth_getBlockByNumber", [toHexQuantity(blockNumber), false], budget);
    const parsed = parseBlockHeader(rawBlock, `block ${blockNumber}`);
    if (parsed.number !== blockNumber) {
      throw new Error(`Block number mismatch: requested ${blockNumber}, got ${parsed.number}`);
    }
    cache.set(blockNumber, parsed);
    return parsed;
  }

  function decodeCanonicalTransferLog(rawLog, fallbackTime) {
    if (!rawLog || typeof rawLog !== "object") {
      throw new Error("Malformed log entry");
    }
    if (rawLog.removed === true) {
      throw new Error("Encountered non-canonical removed log");
    }
    if (typeof rawLog.address !== "string" || rawLog.address.toLowerCase() !== usdcLower) {
      return null;
    }
    if (!Array.isArray(rawLog.topics) || rawLog.topics.length !== 3) {
      return null;
    }
    if (typeof rawLog.topics[0] !== "string" || rawLog.topics[0].toLowerCase() !== transferTopic) {
      return null;
    }
    if (
      typeof rawLog.topics[1] !== "string" ||
      typeof rawLog.topics[2] !== "string" ||
      !paddedAddressTopicPattern.test(rawLog.topics[1]) ||
      !paddedAddressTopicPattern.test(rawLog.topics[2])
    ) {
      throw new Error("Malformed ERC20 Transfer topic address");
    }
    if (typeof rawLog.data !== "string" || !wordHexPattern.test(rawLog.data)) {
      throw new Error("Malformed ERC20 Transfer data word");
    }
    if (typeof rawLog.transactionHash !== "string" || !txHashPattern.test(rawLog.transactionHash)) {
      throw new Error("Malformed log transactionHash");
    }

    const block = parseHexNumber(rawLog.blockNumber, "log.blockNumber");
    const index = parseHexNumber(rawLog.logIndex, "log.logIndex");
    const from = "0x" + rawLog.topics[1].slice(26).toLowerCase();
    const to = "0x" + rawLog.topics[2].slice(26).toLowerCase();
    const units = BigInt(rawLog.data);
    const hash = rawLog.transactionHash.toLowerCase();

    let time = fallbackTime;
    if (rawLog.blockTimestamp !== undefined && rawLog.blockTimestamp !== null) {
      time = parseHexNumber(rawLog.blockTimestamp, "log.blockTimestamp");
    }

    return {
      hash,
      index,
      from,
      to,
      units,
      time,
      block
    };
  }

  function sortTransferRows(rows) {
    return rows.sort((leftRow, rightRow) => {
      if (leftRow.block !== rightRow.block) {
        return leftRow.block - rightRow.block;
      }
      return leftRow.index - rightRow.index;
    });
  }

  function clampProgress(value) {
    if (!Number.isFinite(value)) {
      return 0;
    }
    if (value < 0) {
      return 0;
    }
    if (value > 1) {
      return 1;
    }
    return value;
  }

  async function findFirstBlockAtOrAfter(targetTime, highBlock, cache, budget) {
    if (highBlock.timestamp < targetTime) {
      throw new Error("Target timestamp exceeds upper bound block");
    }

    let upper = highBlock;
    let lower = null;

    if (upper.number === 0) {
      return 0;
    }

    const sampleDelta = Math.min(upper.number, 2000);
    const sampleBlock = await fetchBlockByNumber(upper.number - sampleDelta, cache, budget);
    let secPerBlock = (upper.timestamp - sampleBlock.timestamp) / (upper.number - sampleBlock.number);
    if (!Number.isFinite(secPerBlock) || secPerBlock <= 0) {
      secPerBlock = 0.2;
    }

    if (sampleBlock.timestamp < targetTime) {
      lower = sampleBlock;
    } else {
      upper = sampleBlock;
      let stepMultiplier = 1.01;
      while (!lower) {
        const remainingSeconds = upper.timestamp - targetTime;
        const estimatedBlocks = Math.max(1, Math.ceil((remainingSeconds / secPerBlock) * stepMultiplier));
        const probeNumber = Math.max(0, upper.number - estimatedBlocks);
        const probeBlock = await fetchBlockByNumber(probeNumber, cache, budget);
        if (probeBlock.timestamp < targetTime) {
          lower = probeBlock;
          break;
        }
        if (probeNumber === 0) {
          return 0;
        }
        const observedSec = (upper.timestamp - probeBlock.timestamp) / (upper.number - probeBlock.number);
        if (Number.isFinite(observedSec) && observedSec > 0) {
          secPerBlock = observedSec;
        }
        upper = probeBlock;
        stepMultiplier = Math.min(stepMultiplier * 2, 16);
      }
    }

    let prevSpan = upper.number - lower.number;
    while (lower.number + 1 < upper.number) {
      const span = upper.number - lower.number;
      let midNumber;
      if (span <= 8 || upper.timestamp <= lower.timestamp) {
        midNumber = Math.floor((lower.number + upper.number) / 2);
      } else {
        const ratio = (targetTime - lower.timestamp) / (upper.timestamp - lower.timestamp);
        const interpolated = lower.number + Math.round(ratio * span);
        const margin = Math.max(1, Math.floor(span * 0.05));
        const clamped = Math.min(upper.number - margin, Math.max(lower.number + margin, interpolated));
        midNumber = span > prevSpan * 0.75 ? Math.floor((lower.number + upper.number) / 2) : clamped;
      }
      prevSpan = span;

      const midBlock = await fetchBlockByNumber(midNumber, cache, budget);
      if (midBlock.timestamp < targetTime) {
        lower = midBlock;
      } else {
        upper = midBlock;
      }
    }

    return upper.number;
  }

  function tooManyTransfersError() {
    return new Error(`This wallet has more than ${maxTransfers} transfers that day, which is over the limit`);
  }

  async function fetchLogsAdaptive(fromBlock, toBlock, topics, budget) {
    try {
      const logs = await rpcCall(
        "eth_getLogs",
        [
          {
            address: usdcLower,
            fromBlock: toHexQuantity(fromBlock),
            toBlock: toHexQuantity(toBlock),
            topics
          }
        ],
        budget
      );
      if (!Array.isArray(logs)) {
        throw new Error("Malformed eth_getLogs response");
      }
      return logs;
    } catch (caughtError) {
      if (caughtError && caughtError.rpcError && String(caughtError.rpcError.message).includes("max results")) {
        throw tooManyTransfersError();
      }
      if (fromBlock < toBlock && caughtError && caughtError.rpcError && isRangeOrLimitError(caughtError.rpcError)) {
        const midBlock = Math.floor((fromBlock + toBlock) / 2);
        const leftLogs = await fetchLogsAdaptive(fromBlock, midBlock, topics, budget);
        const rightLogs = await fetchLogsAdaptive(midBlock + 1, toBlock, topics, budget);
        return leftLogs.concat(rightLogs);
      }
      throw caughtError;
    }
  }

  async function readTransfersImpl(wallet, start, end, onProgress, inboundOnly) {
    if (typeof wallet !== "string" || !lowercaseAddressPattern.test(wallet)) {
      throw new Error("wallet must be a lowercase 0x 40-hex-character address");
    }
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start) {
      throw new Error("start and end must be integer Unix seconds with end > start");
    }
    if (end - start > maxRangeSeconds) {
      throw new Error(`Requested range exceeds ${maxRangeSeconds} seconds`);
    }
    if (typeof onProgress !== "function") {
      throw new Error("onProgress must be a function");
    }
    if (typeof inboundOnly !== "boolean") {
      throw new Error("inboundOnly must be a boolean");
    }

    onProgress(0);
    await ensureBaseChain();

    const budget = { used: 0, limit: maxRequestsPerScan };
    const blockCache = new Map();

    const finalizedHead = await fetchBlockByTag("finalized", budget);
    blockCache.set(finalizedHead.number, finalizedHead);

    const through = Math.min(end - 1, finalizedHead.timestamp);
    if (through < start) {
      throw new Error("No finalized period available for requested range");
    }

    onProgress(0.05);

    const fromBlock = await findFirstBlockAtOrAfter(start, finalizedHead, blockCache, budget);
    onProgress(0.15);

    let toBlock;
    if (through >= finalizedHead.timestamp) {
      toBlock = finalizedHead.number;
    } else {
      const firstAfterThrough = await findFirstBlockAtOrAfter(through + 1, finalizedHead, blockCache, budget);
      toBlock = firstAfterThrough - 1;
    }
    onProgress(0.25);

    if (toBlock < fromBlock) {
      onProgress(1);
      return { rows: [], through };
    }

    const paddedWallet = "0x000000000000000000000000" + wallet.slice(2);
    const topicFilters = inboundOnly
      ? [[transferTopic, null, paddedWallet]]
      : [
          [transferTopic, null, paddedWallet],
          [transferTopic, paddedWallet, null]
        ];

    const ranges = [];
    for (let cursor = fromBlock; cursor <= toBlock; cursor += maxLogRangeBlocks) {
      ranges.push({
        startBlock: cursor,
        endBlock: Math.min(toBlock, cursor + maxLogRangeBlocks - 1)
      });
    }

    const totalSteps = ranges.length * topicFilters.length;
    let completedSteps = 0;
    const dedupMap = new Map();

    for (const rangeItem of ranges) {
      for (const topics of topicFilters) {
        const rawLogs = await fetchLogsAdaptive(rangeItem.startBlock, rangeItem.endBlock, topics, budget);
        for (const rawLog of rawLogs) {
          const decoded = decodeCanonicalTransferLog(rawLog, null);
          if (!decoded) {
            continue;
          }
          if (decoded.block < fromBlock || decoded.block > toBlock) {
            throw new Error("Received log outside requested block range");
          }
          if (inboundOnly) {
            if (decoded.to !== wallet) {
              throw new Error("Received non-inbound transfer in inboundOnly scan");
            }
          } else if (decoded.from !== wallet && decoded.to !== wallet) {
            throw new Error("Received transfer unrelated to requested wallet");
          }

          const dedupKey = `${decoded.hash}:${decoded.index}`;
          if (!dedupMap.has(dedupKey)) {
            if (dedupMap.size >= maxTransfers) {
              throw tooManyTransfersError();
            }
            dedupMap.set(dedupKey, decoded);
          }
        }
        completedSteps += 1;
        onProgress(clampProgress(0.25 + (completedSteps / totalSteps) * 0.65));
      }
    }

    const rows = Array.from(dedupMap.values());
    for (const row of rows) {
      if (row.time === null) {
        const header = await fetchBlockByNumber(row.block, blockCache, budget);
        row.time = header.timestamp;
      }
      if (!Number.isSafeInteger(row.time) || row.time < start || row.time > through) {
        throw new Error("Log timestamp outside requested finalized UTC window");
      }
    }

    sortTransferRows(rows);
    onProgress(1);
    return { rows, through };
  }

  async function readReceiptImpl(hash) {
    if (typeof hash !== "string" || !txHashPattern.test(hash)) {
      throw new Error("hash must be a valid 0x 64-hex-character transaction hash");
    }

    await ensureBaseChain();
    const normalizedHash = hash.toLowerCase();

    const receipt = await rpcCall("eth_getTransactionReceipt", [normalizedHash], null).catch((caughtError) => {
      if (caughtError.outOfHistory) {
        return null;
      }
      throw caughtError;
    });
    if (!receipt || typeof receipt !== "object") {
      throw new Error("No receipt for that hash on Base. Check it, or retry shortly if the transfer is still pending");
    }
    if (typeof receipt.transactionHash !== "string" || receipt.transactionHash.toLowerCase() !== normalizedHash) {
      throw new Error("Receipt transactionHash mismatch");
    }
    if (receipt.status !== "0x1") {
      throw new Error("That transaction failed onchain, so it paid nothing");
    }
    if (typeof receipt.blockHash !== "string" || !txHashPattern.test(receipt.blockHash)) {
      throw new Error("Malformed receipt blockHash");
    }

    const receiptBlockNumber = parseHexNumber(receipt.blockNumber, "receipt.blockNumber");
    const receiptBlockHash = receipt.blockHash.toLowerCase();

    const safeBlock = await fetchBlockByTag("safe", null);
    if (safeBlock.number < receiptBlockNumber) {
      throw new Error("Base has not settled that transaction yet. This usually takes a minute or two, so verify the same hash again shortly");
    }

    const canonicalBlock = await fetchBlockByTag(toHexQuantity(receiptBlockNumber), null);
    if (canonicalBlock.number !== receiptBlockNumber || canonicalBlock.hash !== receiptBlockHash) {
      throw new Error("Receipt block does not match canonical chain block");
    }

    const headBlock = await fetchBlockByTag("latest", null);
    const paymentTime = canonicalBlock.timestamp;
    const headTime = headBlock.timestamp;
    if (headTime < paymentTime) {
      throw new Error("Stale or inconsistent head block timestamp");
    }

    if (!Array.isArray(receipt.logs)) {
      throw new Error("Malformed receipt logs");
    }

    const dedupMap = new Map();
    for (const rawLog of receipt.logs) {
      if (rawLog && rawLog.removed === true) {
        throw new Error("Encountered removed log in receipt");
      }
      const decoded = decodeCanonicalTransferLog(rawLog, paymentTime);
      if (!decoded) {
        continue;
      }
      if (decoded.hash !== normalizedHash) {
        throw new Error("Receipt log transactionHash mismatch");
      }
      if (decoded.block !== receiptBlockNumber) {
        throw new Error("Receipt log blockNumber mismatch");
      }
      if (typeof rawLog.blockHash === "string" && rawLog.blockHash.toLowerCase() !== receiptBlockHash) {
        throw new Error("Receipt log blockHash mismatch");
      }
      decoded.time = paymentTime;
      const dedupKey = `${decoded.hash}:${decoded.index}`;
      if (!dedupMap.has(dedupKey)) {
        dedupMap.set(dedupKey, decoded);
      }
    }

    const rows = sortTransferRows(Array.from(dedupMap.values()));
    return {
      rows,
      time: paymentTime,
      now: headTime
    };
  }

  async function baseTimeImpl(finalized) {
    if (typeof finalized !== "boolean") {
      throw new Error("finalized must be a boolean");
    }
    await ensureBaseChain();
    const headBlock = await fetchBlockByTag(finalized ? "finalized" : "latest", null);
    const localNowSeconds = Math.floor(Date.now() / 1000);
    if (headBlock.timestamp > localNowSeconds + maxClockSkewSeconds) {
      throw new Error("Chain head timestamp is unexpectedly far in the future");
    }
    return headBlock.timestamp;
  }

  return {
    readTransfersImpl,
    readReceiptImpl,
    baseTimeImpl
  };
})();

export async function readTransfers(wallet, start, end, onProgress = () => {}, inboundOnly = false) {
  return baseRpcCore.readTransfersImpl(wallet, start, end, onProgress, inboundOnly);
}

export async function readReceipt(hash) {
  return baseRpcCore.readReceiptImpl(hash);
}

export async function baseTime(finalized = true) {
  return baseRpcCore.baseTimeImpl(finalized);
}
