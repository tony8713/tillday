export function analyzeDay(wallet, rows) {
  const normalizedWallet = typeof wallet === "string" ? wallet.toLowerCase() : "";
  const sourceRows = Array.isArray(rows) ? rows : [];

  let incoming = 0n;
  let outgoing = 0n;
  let inCount = 0;
  let outCount = 0;
  const senderSet = new Set();
  const receiverSet = new Set();
  const included = [];

  for (let rowIdx = 0; rowIdx < sourceRows.length; rowIdx += 1) {
    const row = sourceRows[rowIdx];
    if (!row || typeof row !== "object") {
      continue;
    }
    const fromAddr = typeof row.from === "string" ? row.from.toLowerCase() : "";
    const toAddr = typeof row.to === "string" ? row.to.toLowerCase() : "";
    const unitsVal = typeof row.units === "bigint" ? row.units : 0n;

    if (unitsVal <= 0n) {
      continue;
    }
    const isFromWallet = fromAddr === normalizedWallet;
    const isToWallet = toAddr === normalizedWallet;
    if (isFromWallet === isToWallet) {
      continue;
    }

    const direction = isToWallet ? "in" : "out";
    const peer = isToWallet ? fromAddr : toAddr;

    if (direction === "in") {
      incoming += unitsVal;
      inCount += 1;
      senderSet.add(peer);
    } else {
      outgoing += unitsVal;
      outCount += 1;
      receiverSet.add(peer);
    }

    included.push({
      from: fromAddr,
      to: toAddr,
      units: unitsVal,
      hash: typeof row.hash === "string" ? row.hash.toLowerCase() : "",
      index: Number(row.index),
      time: Number(row.time),
      block: Number(row.block),
      direction,
      peer,
      score: null,
      reason: "",
      flagged: false
    });
  }

  included.sort((leftRow, rightRow) => {
    if (leftRow.time !== rightRow.time) {
      return leftRow.time - rightRow.time;
    }
    if (leftRow.block !== rightRow.block) {
      return leftRow.block - rightRow.block;
    }
    if (leftRow.index !== rightRow.index) {
      return leftRow.index - rightRow.index;
    }
    if (leftRow.hash < rightRow.hash) {
      return -1;
    }
    if (leftRow.hash > rightRow.hash) {
      return 1;
    }
    return 0;
  });

  const entryCount = included.length;
  const baseResult = {
    incoming,
    outgoing,
    net: incoming - outgoing,
    inCount,
    outCount,
    senders: senderSet.size,
    receivers: receiverSet.size,
    enabled: false,
    entries: included
  };

  if (entryCount < 8) {
    return baseResult;
  }

  function computeMedian(values) {
    const sorted = values.slice().sort((leftVal, rightVal) => leftVal - rightVal);
    const len = sorted.length;
    if (len === 0) {
      return 0;
    }
    const mid = Math.floor(len / 2);
    if (len % 2 === 1) {
      return sorted[mid];
    }
    return (sorted[mid - 1] + sorted[mid]) / 2;
  }

  function computeQuantile(sortedValues, prob) {
    const len = sortedValues.length;
    if (len === 0) {
      return 0;
    }
    const pos = (len - 1) * prob;
    const lowIdx = Math.floor(pos);
    const highIdx = Math.ceil(pos);
    if (lowIdx === highIdx) {
      return sortedValues[lowIdx];
    }
    const weight = pos - lowIdx;
    return sortedValues[lowIdx] * (1 - weight) + sortedValues[highIdx] * weight;
  }

  function formatUsdc(microUnits) {
    const whole = microUnits / 1000000n;
    const frac = microUnits % 1000000n;
    if (whole === 0n && frac < 10000n) {
      const padded = frac.toString().padStart(6, "0").replace(/0+$/, "");
      return `0.${padded || "0"} USDC`;
    }
    const cents = (frac + 5000n) / 10000n;
    if (cents >= 100n) {
      return `${(whole + 1n).toString()}.00 USDC`;
    }
    return `${whole.toString()}.${cents.toString().padStart(2, "0")} USDC`;
  }

  function formatDuration(secondsVal) {
    if (secondsVal >= 3600) {
      return `${(secondsVal / 3600).toFixed(1)}h`;
    }
    if (secondsVal >= 60) {
      return `${Math.round(secondsVal / 60)}m`;
    }
    return `${Math.round(secondsVal)}s`;
  }

  const peerCounts = new Map();
  for (let idx = 0; idx < entryCount; idx += 1) {
    const peerAddr = included[idx].peer;
    peerCounts.set(peerAddr, (peerCounts.get(peerAddr) || 0) + 1);
  }

  const rawLogAmounts = new Array(entryCount);
  const rawDirections = new Array(entryCount);
  const rawPeerCounts = new Array(entryCount);
  const rawHours = new Array(entryCount);
  const rawGapLogs = new Array(entryCount);
  const rawGaps = new Array(entryCount);
  const rawAmountNums = new Array(entryCount);
  const rawPeerFreqs = new Array(entryCount);

  for (let idx = 0; idx < entryCount; idx += 1) {
    const item = included[idx];
    const amountNum = Number(item.units);
    rawAmountNums[idx] = amountNum;
    rawLogAmounts[idx] = Math.log1p(amountNum);
    rawDirections[idx] = item.direction === "out" ? 1 : 0;
    const peerFreq = peerCounts.get(item.peer) || 1;
    rawPeerFreqs[idx] = peerFreq;
    rawPeerCounts[idx] = Math.log1p(peerFreq);
    const secInDay = ((item.time % 86400) + 86400) % 86400;
    rawHours[idx] = secInDay / 3600;

    const prevGap = idx > 0 ? Math.max(0, item.time - included[idx - 1].time) : Infinity;
    const nextGap = idx < entryCount - 1 ? Math.max(0, included[idx + 1].time - item.time) : Infinity;
    const nearestGap = Math.min(prevGap, nextGap);
    const safeGap = Number.isFinite(nearestGap) ? nearestGap : 0;
    rawGaps[idx] = safeGap;
    rawGapLogs[idx] = Math.log1p(safeGap);
  }

  const rawColumns = [rawLogAmounts, rawDirections, rawPeerCounts, rawHours, rawGapLogs];
  const featureCount = rawColumns.length;
  const scaledColumns = new Array(featureCount);
  const columnMedians = new Array(featureCount);
  const columnScales = new Array(featureCount);
  let activeColumnCount = 0;

  for (let colIdx = 0; colIdx < featureCount; colIdx += 1) {
    const col = rawColumns[colIdx];
    const sortedCol = col.slice().sort((leftVal, rightVal) => leftVal - rightVal);
    const minVal = sortedCol[0];
    const maxVal = sortedCol[entryCount - 1];
    const medVal = computeMedian(sortedCol);
    columnMedians[colIdx] = medVal;

    if (maxVal - minVal <= 1e-12) {
      columnScales[colIdx] = 0;
      scaledColumns[colIdx] = new Array(entryCount).fill(0);
      continue;
    }

    activeColumnCount += 1;
    const absDevs = new Array(entryCount);
    for (let idx = 0; idx < entryCount; idx += 1) {
      absDevs[idx] = Math.abs(col[idx] - medVal);
    }
    const madVal = computeMedian(absDevs);
    const iqrVal = computeQuantile(sortedCol, 0.75) - computeQuantile(sortedCol, 0.25);
    let scaleVal = madVal * 1.4826;
    if (scaleVal <= 1e-12) {
      scaleVal = iqrVal > 1e-12 ? iqrVal : maxVal - minVal;
    }
    columnScales[colIdx] = scaleVal;

    const scaled = new Array(entryCount);
    for (let idx = 0; idx < entryCount; idx += 1) {
      scaled[idx] = (col[idx] - medVal) / scaleVal;
    }
    scaledColumns[colIdx] = scaled;
  }

  if (activeColumnCount === 0) {
    return baseResult;
  }

  const featureVectors = new Array(entryCount);
  for (let idx = 0; idx < entryCount; idx += 1) {
    featureVectors[idx] = [
      scaledColumns[0][idx],
      scaledColumns[1][idx],
      scaledColumns[2][idx],
      scaledColumns[3][idx],
      scaledColumns[4][idx]
    ];
  }

  let prngState = 0x54494c44 ^ entryCount;
  function nextRandom() {
    prngState = (prngState + 0x6d2b79f5) | 0;
    let mixed = Math.imul(prngState ^ (prngState >>> 15), 1 | prngState);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  }

  function avgPathFactor(nodeSize) {
    if (nodeSize <= 1) {
      return 0;
    }
    if (nodeSize === 2) {
      return 1;
    }
    return 2 * (Math.log(nodeSize - 1) + 0.5772156649) - (2 * (nodeSize - 1)) / nodeSize;
  }

  function buildTree(indices, depth, maxDepth) {
    const nodeSize = indices.length;
    if (depth >= maxDepth || nodeSize <= 1) {
      return { leaf: true, size: nodeSize };
    }

    const candidateFeatures = [];
    for (let colIdx = 0; colIdx < featureCount; colIdx += 1) {
      let minVal = Infinity;
      let maxVal = -Infinity;
      for (let pos = 0; pos < nodeSize; pos += 1) {
        const val = featureVectors[indices[pos]][colIdx];
        if (val < minVal) {
          minVal = val;
        }
        if (val > maxVal) {
          maxVal = val;
        }
      }
      if (maxVal - minVal > 1e-12) {
        candidateFeatures.push({ colIdx, minVal, maxVal });
      }
    }

    if (candidateFeatures.length === 0) {
      return { leaf: true, size: nodeSize };
    }

    const picked = candidateFeatures[Math.floor(nextRandom() * candidateFeatures.length)];
    const splitVal = picked.minVal + nextRandom() * (picked.maxVal - picked.minVal);
    const leftIndices = [];
    const rightIndices = [];

    for (let pos = 0; pos < nodeSize; pos += 1) {
      const rowIdx = indices[pos];
      if (featureVectors[rowIdx][picked.colIdx] < splitVal) {
        leftIndices.push(rowIdx);
      } else {
        rightIndices.push(rowIdx);
      }
    }

    if (leftIndices.length === 0 || rightIndices.length === 0) {
      return { leaf: true, size: nodeSize };
    }

    return {
      leaf: false,
      colIdx: picked.colIdx,
      splitVal,
      left: buildTree(leftIndices, depth + 1, maxDepth),
      right: buildTree(rightIndices, depth + 1, maxDepth)
    };
  }

  function pathLength(node, vector, depth) {
    let current = node;
    let currentDepth = depth;
    while (!current.leaf) {
      if (vector[current.colIdx] < current.splitVal) {
        current = current.left;
      } else {
        current = current.right;
      }
      currentDepth += 1;
    }
    return currentDepth + avgPathFactor(current.size);
  }

  const treeCount = 80;
  const sampleSize = Math.min(256, entryCount);
  const maxDepth = Math.max(1, Math.ceil(Math.log2(sampleSize)));
  const indexPool = new Array(entryCount);
  for (let idx = 0; idx < entryCount; idx += 1) {
    indexPool[idx] = idx;
  }

  const forest = new Array(treeCount);
  for (let treeIdx = 0; treeIdx < treeCount; treeIdx += 1) {
    const sample = new Array(sampleSize);
    for (let pos = 0; pos < sampleSize; pos += 1) {
      const swapIdx = pos + Math.floor(nextRandom() * (entryCount - pos));
      const tempVal = indexPool[pos];
      indexPool[pos] = indexPool[swapIdx];
      indexPool[swapIdx] = tempVal;
      sample[pos] = indexPool[pos];
    }
    forest[treeIdx] = buildTree(sample, 0, maxDepth);
  }

  const normFactor = avgPathFactor(sampleSize);
  const scores = new Array(entryCount);
  for (let idx = 0; idx < entryCount; idx += 1) {
    let totalPath = 0;
    const vector = featureVectors[idx];
    for (let treeIdx = 0; treeIdx < treeCount; treeIdx += 1) {
      totalPath += pathLength(forest[treeIdx], vector, 0);
    }
    const avgPath = totalPath / treeCount;
    const rawScore = normFactor > 0 ? Math.pow(2, -avgPath / normFactor) : 0;
    const clampedScore = Math.max(0, Math.min(1, rawScore));
    const roundedScore = Math.round(clampedScore * 10000) / 10000;
    scores[idx] = roundedScore;
    included[idx].score = roundedScore;
  }

  const medianScore = computeMedian(scores);
  const scoreAbsDevs = scores.map((scoreVal) => Math.abs(scoreVal - medianScore));
  const madScore = computeMedian(scoreAbsDevs);
  const scoreCutoff = Math.max(0.65, medianScore + Math.max(0.1, 3 * 1.4826 * madScore));
  const maxFlags = Math.max(1, Math.min(10, Math.ceil(entryCount * 0.05)));

  const candidateIndices = [];
  for (let idx = 0; idx < entryCount; idx += 1) {
    if (scores[idx] >= scoreCutoff) {
      candidateIndices.push(idx);
    }
  }
  candidateIndices.sort((leftIdx, rightIdx) => scores[rightIdx] - scores[leftIdx]);
  const flaggedIndices = candidateIndices.slice(0, maxFlags);

  const sortedUnits = included.map((item) => item.units).sort((leftVal, rightVal) => (leftVal < rightVal ? -1 : leftVal > rightVal ? 1 : 0));
  const medianUnits = sortedUnits[Math.floor(entryCount / 2)];
  const medianAmountNum = Number(medianUnits);
  const medianPeerFreq = computeMedian(Array.from(peerCounts.values()));
  const medianGap = computeMedian(rawGaps);

  function buildReason(idx) {
    const item = included[idx];
    const observations = [];

    const amountRatio = medianAmountNum > 0 ? rawAmountNums[idx] / medianAmountNum : 1;
    if (amountRatio >= 3) {
      observations.push({
        priority: Math.abs(featureVectors[idx][0]),
        text: `amount ${formatUsdc(item.units)} is ${amountRatio.toFixed(1)}x the day median of ${formatUsdc(medianUnits)}`
      });
    } else if (amountRatio > 0 && amountRatio <= 0.25 && medianAmountNum >= 1000000) {
      observations.push({
        priority: Math.abs(featureVectors[idx][0]),
        text: `amount ${formatUsdc(item.units)} is ${amountRatio < 0.01 ? "under 0.01" : amountRatio.toFixed(2)}x the day median of ${formatUsdc(medianUnits)}`
      });
    }

    const dirCount = item.direction === "out" ? outCount : inCount;
    const dirRatio = dirCount / entryCount;
    if (dirRatio <= 0.15 && dirCount <= 5) {
      const dirLabel = item.direction === "out" ? "outflow" : "inflow";
      observations.push({
        priority: Math.abs(featureVectors[idx][1]) + 0.5,
        text: `rare ${dirLabel} (${dirCount} of ${entryCount} transfers)`
      });
    }

    const peerFreq = rawPeerFreqs[idx];
    if (peerFreq === 1 && medianPeerFreq >= 3) {
      observations.push({
        priority: Math.abs(featureVectors[idx][2]),
        text: `single transfer with this counterparty (day median ${Math.round(medianPeerFreq)} per counterparty)`
      });
    } else if (medianPeerFreq > 0 && peerFreq >= Math.max(5, medianPeerFreq * 3)) {
      observations.push({
        priority: Math.abs(featureVectors[idx][2]),
        text: `high counterparty frequency (${peerFreq} transfers vs day median ${Math.round(medianPeerFreq)})`
      });
    }

    const gapSec = rawGaps[idx];
    if (gapSec >= 1800 && (medianGap === 0 || gapSec >= medianGap * 3)) {
      observations.push({
        priority: Math.abs(featureVectors[idx][4]),
        text: `isolated timing (${formatDuration(gapSec)} from nearest transfer vs ${formatDuration(medianGap)} median gap)`
      });
    }

    observations.sort((leftObs, rightObs) => rightObs.priority - leftObs.priority);
    if (observations.length > 0) {
      return observations.slice(0, 3).map((obs) => obs.text).join("; ");
    }

    const dirLabel = item.direction === "out" ? "outflow" : "inflow";
    return `unusual combination of ${dirLabel} amount (${formatUsdc(item.units)}), counterparty frequency (${peerFreq}), and timing relative to day baseline (median ${formatUsdc(medianUnits)})`;
  }

  for (let pos = 0; pos < flaggedIndices.length; pos += 1) {
    const idx = flaggedIndices[pos];
    included[idx].flagged = true;
    included[idx].reason = buildReason(idx);
  }

  baseResult.enabled = true;
  return baseResult;
}
