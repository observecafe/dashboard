export interface PromSample {
  labels: Record<string, string>
  labelKey: string
  value: number
}

export interface PromSnapshot {
  ts: number
  metrics: Map<string, PromSample[]>
}

export type LabelFilter = Record<string, string | RegExp>

const LINE_RE = /^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{([^}]*)\})?\s+([^\s]+)(?:\s+[^\s]+)?$/
const LABEL_PAIR_RE = /([a-zA-Z_][a-zA-Z0-9_]*)="((?:[^"\\]|\\.)*)"/g

function unescapeLabelValue(raw: string): string {
  if (!raw.includes('\\')) return raw
  return raw.replace(/\\(["\\n])/g, (_, ch) => {
    if (ch === 'n') return '\n'
    return ch
  })
}

function parseLabels(rawLabels: string | undefined): { labels: Record<string, string>; labelKey: string } {
  if (!rawLabels || !rawLabels.trim()) {
    return { labels: {}, labelKey: '' }
  }
  const labels: Record<string, string> = {}
  const keys: string[] = []
  LABEL_PAIR_RE.lastIndex = 0
  let match: RegExpExecArray | null = LABEL_PAIR_RE.exec(rawLabels)
  while (match !== null) {
    const k = match[1]
    const v = unescapeLabelValue(match[2])
    labels[k] = v
    keys.push(k)
    match = LABEL_PAIR_RE.exec(rawLabels)
  }
  keys.sort()
  const labelKey = keys.map((k) => `${k}=${labels[k]}`).join('\u0001')
  return { labels, labelKey }
}

function parsePromNumber(raw: string): number {
  if (raw === '+Inf' || raw === 'Inf') return Number.POSITIVE_INFINITY
  if (raw === '-Inf') return Number.NEGATIVE_INFINITY
  if (raw === 'NaN') return Number.NaN
  return Number(raw)
}

/**
 * Parse Prometheus text exposition format (version 0.0.4) into a structured metric map.
 */
export function parsePrometheusText(text: string, ts = Date.now()): PromSnapshot {
  const metrics = new Map<string, PromSample[]>()
  const lines = text.split('\n')

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim()
    if (!line || line.charCodeAt(0) === 35 /* '#' */) continue

    const match = LINE_RE.exec(line)
    if (!match) continue

    const name = match[1]
    const rawLabels = match[2]
    const value = parsePromNumber(match[3])
    if (Number.isNaN(value)) continue

    const { labels, labelKey } = parseLabels(rawLabels)
    let bucket = metrics.get(name)
    if (!bucket) {
      bucket = []
      metrics.set(name, bucket)
    }
    bucket.push({ labels, labelKey, value })
  }

  return { ts, metrics }
}

function matchesFilter(labels: Record<string, string>, filter?: LabelFilter): boolean {
  if (!filter) return true
  const keys = Object.keys(filter)
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i]
    const rule = filter[k]
    const actual = labels[k] ?? ''
    if (rule instanceof RegExp) {
      if (!rule.test(actual)) return false
    } else if (actual !== rule) {
      return false
    }
  }
  return true
}

/**
 * Standard Prometheus histogram_quantile linear interpolation over cumulative buckets.
 * `buckets` maps upper bound (`le`) -> non-negative delta count in that bucket.
 */
export function computeHistogramQuantile(buckets: Array<{ le: number; count: number }>, q: number): number | null {
  if (buckets.length === 0) return null
  const sorted = [...buckets].sort((a, b) => a.le - b.le)
  const total = sorted[sorted.length - 1].count
  if (total <= 0) return null

  const rank = q * total
  let prevBound = 0
  let prevCount = 0

  for (let i = 0; i < sorted.length; i += 1) {
    const { le, count } = sorted[i]
    if (!Number.isFinite(le)) {
      // +Inf bucket: return highest finite upper bound per Prometheus spec
      return prevBound
    }
    if (count >= rank) {
      const bucketCount = count - prevCount
      if (bucketCount <= 0) return le
      const fraction = (rank - prevCount) / bucketCount
      return prevBound + (le - prevBound) * fraction
    }
    prevBound = le
    prevCount = count
  }

  return prevBound
}

/**
 * In-memory ring buffer of Prometheus text snapshots for zero-backend rate,
 * delta-histogram quantile, and in-session sparkline calculations.
 */
export class MetricsRingBuffer {
  private readonly capacity: number

  private readonly frames: PromSnapshot[] = []

  constructor(capacity = 60) {
    this.capacity = capacity
  }

  push(snapshot: PromSnapshot): void {
    this.frames.push(snapshot)
    if (this.frames.length > this.capacity) {
      this.frames.shift()
    }
  }

  clear(): void {
    this.frames.length = 0
  }

  get length(): number {
    return this.frames.length
  }

  get latest(): PromSnapshot | null {
    return this.frames.length > 0 ? this.frames[this.frames.length - 1] : null
  }

  get previous(): PromSnapshot | null {
    return this.frames.length >= 2 ? this.frames[this.frames.length - 2] : null
  }

  /**
   * Pick a reference frame ~windowMs ago (defaults to previous frame or up to 60s window
   * for smooth rates similar to PromQL `[1m]`).
   */
  private getBaseFrame(windowMs = 60_000): PromSnapshot | null {
    if (this.frames.length < 2) return null
    const latest = this.frames[this.frames.length - 1]
    let candidate = this.frames[this.frames.length - 2]
    for (let i = this.frames.length - 2; i >= 0; i -= 1) {
      const frame = this.frames[i]
      if (latest.ts - frame.ts <= windowMs) {
        candidate = frame
      } else {
        break
      }
    }
    return candidate
  }

  /** Resolve first metric name present in the latest snapshot from an ordered candidate list. */
  resolveMetricName(candidates: string[]): string | null {
    const snap = this.latest
    if (!snap) return null
    for (let i = 0; i < candidates.length; i += 1) {
      if (snap.metrics.has(candidates[i])) return candidates[i]
    }
    return null
  }

  hasAnyMetric(candidates: string[]): boolean {
    return this.resolveMetricName(candidates) !== null
  }

  /** Sum of a gauge metric across all matching label series in the latest frame. */
  getGaugeSum(candidates: string | string[], filter?: LabelFilter): number | null {
    const snap = this.latest
    if (!snap) return null
    const name = this.resolveMetricName(Array.isArray(candidates) ? candidates : [candidates])
    if (!name) return null
    const samples = snap.metrics.get(name)
    if (!samples) return null

    let sum = 0
    let matched = false
    for (let i = 0; i < samples.length; i += 1) {
      const s = samples[i]
      if (!matchesFilter(s.labels, filter)) continue
      if (Number.isFinite(s.value)) {
        sum += s.value
        matched = true
      }
    }
    return matched ? sum : null
  }

  /** Sum of a gauge metric grouped by a specific label key. */
  getGaugeByLabel(candidates: string | string[], groupLabel: string, filter?: LabelFilter): Record<string, number> {
    const snap = this.latest
    const result: Record<string, number> = {}
    if (!snap) return result
    const name = this.resolveMetricName(Array.isArray(candidates) ? candidates : [candidates])
    if (!name) return result
    const samples = snap.metrics.get(name) || []
    for (let i = 0; i < samples.length; i += 1) {
      const s = samples[i]
      if (!matchesFilter(s.labels, filter)) continue
      const key = s.labels[groupLabel] ?? ''
      if (Number.isFinite(s.value)) {
        result[key] = (result[key] || 0) + s.value
      }
    }
    return result
  }

  /**
   * Compute per-second rate of a counter across all matching series.
   * Safely handles counter resets (when curr < prev, treats delta as curr).
   */
  getCounterRate(candidates: string | string[], filter?: LabelFilter, windowMs = 60_000): number | null {
    const curr = this.latest
    const prev = this.getBaseFrame(windowMs)
    if (!curr) return null
    const name = this.resolveMetricName(Array.isArray(candidates) ? candidates : [candidates])
    if (!name) return null
    if (!prev) return null

    const dtSec = (curr.ts - prev.ts) / 1000
    if (dtSec <= 0) return null

    const currSamples = curr.metrics.get(name) || []
    const prevSamples = prev.metrics.get(name) || []
    const prevMap = new Map<string, number>()
    for (let i = 0; i < prevSamples.length; i += 1) {
      prevMap.set(prevSamples[i].labelKey, prevSamples[i].value)
    }

    let deltaSum = 0
    let matched = false
    for (let i = 0; i < currSamples.length; i += 1) {
      const s = currSamples[i]
      if (!matchesFilter(s.labels, filter)) continue
      matched = true
      const prevVal = prevMap.get(s.labelKey)
      if (prevVal === undefined) {
        // New series appeared between frames: count full value if counter started at 0
        deltaSum += Math.max(0, s.value)
      } else if (s.value >= prevVal) {
        deltaSum += s.value - prevVal
      } else {
        // Counter reset (process restart)
        deltaSum += Math.max(0, s.value)
      }
    }

    return matched ? deltaSum / dtSec : null
  }

  /** Compute per-second counter rate grouped by a label key. */
  getCounterRateByLabel(
    candidates: string | string[],
    groupLabel: string,
    filter?: LabelFilter,
    windowMs = 60_000
  ): Record<string, number> {
    const result: Record<string, number> = {}
    const curr = this.latest
    const prev = this.getBaseFrame(windowMs)
    if (!curr || !prev) return result

    const name = this.resolveMetricName(Array.isArray(candidates) ? candidates : [candidates])
    if (!name) return result
    const dtSec = (curr.ts - prev.ts) / 1000
    if (dtSec <= 0) return result

    const currSamples = curr.metrics.get(name) || []
    const prevSamples = prev.metrics.get(name) || []
    const prevMap = new Map<string, number>()
    for (let i = 0; i < prevSamples.length; i += 1) {
      prevMap.set(prevSamples[i].labelKey, prevSamples[i].value)
    }

    for (let i = 0; i < currSamples.length; i += 1) {
      const s = currSamples[i]
      if (!matchesFilter(s.labels, filter)) continue
      const prevVal = prevMap.get(s.labelKey)
      const delta = prevVal === undefined ? Math.max(0, s.value) : s.value >= prevVal ? s.value - prevVal : s.value
      const groupKey = s.labels[groupLabel] ?? ''
      result[groupKey] = (result[groupKey] || 0) + delta / dtSec
    }
    return result
  }

  /**
   * Compute histogram quantile (e.g. q = 0.99) from delta `_bucket` series.
   * Returns raw histogram unit (typically seconds for GreptimeDB elapsed histograms).
   */
  getHistogramQuantile(baseName: string, q: number, filter?: LabelFilter, windowMs = 60_000): number | null {
    const curr = this.latest
    const prev = this.getBaseFrame(windowMs)
    if (!curr || !prev) return null

    const bucketMetric = `${baseName}_bucket`
    const currSamples = curr.metrics.get(bucketMetric)
    if (!currSamples) return null
    const prevSamples = prev.metrics.get(bucketMetric) || []
    const prevMap = new Map<string, number>()
    for (let i = 0; i < prevSamples.length; i += 1) {
      prevMap.set(prevSamples[i].labelKey, prevSamples[i].value)
    }

    const leTotals = new Map<number, number>()
    for (let i = 0; i < currSamples.length; i += 1) {
      const s = currSamples[i]
      if (!matchesFilter(s.labels, filter)) continue
      const leRaw = s.labels.le
      if (leRaw === undefined) continue
      const le = parsePromNumber(leRaw)
      if (Number.isNaN(le)) continue

      const prevVal = prevMap.get(s.labelKey)
      const delta = prevVal === undefined ? Math.max(0, s.value) : s.value >= prevVal ? s.value - prevVal : s.value
      leTotals.set(le, (leTotals.get(le) || 0) + delta)
    }

    const buckets: Array<{ le: number; count: number }> = []
    leTotals.forEach((count, le) => buckets.push({ le, count }))
    return computeHistogramQuantile(buckets, q)
  }

  /** Compute histogram quantile grouped by a label key (e.g. `worker`, `type`, `stage`). */
  getHistogramQuantileByLabel(
    baseName: string,
    q: number,
    groupLabel: string,
    filter?: LabelFilter,
    windowMs = 60_000
  ): Record<string, number> {
    const result: Record<string, number> = {}
    const curr = this.latest
    const prev = this.getBaseFrame(windowMs)
    if (!curr || !prev) return result

    const bucketMetric = `${baseName}_bucket`
    const currSamples = curr.metrics.get(bucketMetric)
    if (!currSamples) return result
    const prevSamples = prev.metrics.get(bucketMetric) || []
    const prevMap = new Map<string, number>()
    for (let i = 0; i < prevSamples.length; i += 1) {
      prevMap.set(prevSamples[i].labelKey, prevSamples[i].value)
    }

    const grouped = new Map<string, Map<number, number>>()
    for (let i = 0; i < currSamples.length; i += 1) {
      const s = currSamples[i]
      if (!matchesFilter(s.labels, filter)) continue
      const leRaw = s.labels.le
      if (leRaw === undefined) continue
      const le = parsePromNumber(leRaw)
      if (Number.isNaN(le)) continue

      const groupKey = s.labels[groupLabel] ?? ''
      let leTotals = grouped.get(groupKey)
      if (!leTotals) {
        leTotals = new Map()
        grouped.set(groupKey, leTotals)
      }
      const prevVal = prevMap.get(s.labelKey)
      const delta = prevVal === undefined ? Math.max(0, s.value) : s.value >= prevVal ? s.value - prevVal : s.value
      leTotals.set(le, (leTotals.get(le) || 0) + delta)
    }

    grouped.forEach((leTotals, groupKey) => {
      const buckets: Array<{ le: number; count: number }> = []
      leTotals.forEach((count, le) => buckets.push({ le, count }))
      const val = computeHistogramQuantile(buckets, q)
      if (val !== null) {
        result[groupKey] = val
      }
    })
    return result
  }

  /** Compute exact average (`Δsum / Δcount`) of a histogram. */
  getHistogramAvg(baseName: string, filter?: LabelFilter, windowMs = 60_000): number | null {
    const sumRate = this.getCounterRate(`${baseName}_sum`, filter, windowMs)
    const countRate = this.getCounterRate(`${baseName}_count`, filter, windowMs)
    if (sumRate === null || countRate === null || countRate <= 0) return null
    return sumRate / countRate
  }

  /** Compute exact average (`Δsum / Δcount`) grouped by label (ideal for stage waterfalls). */
  getHistogramAvgByLabel(
    baseName: string,
    groupLabel: string,
    filter?: LabelFilter,
    windowMs = 60_000
  ): Record<string, number> {
    const sumRates = this.getCounterRateByLabel(`${baseName}_sum`, groupLabel, filter, windowMs)
    const countRates = this.getCounterRateByLabel(`${baseName}_count`, groupLabel, filter, windowMs)
    const result: Record<string, number> = {}
    Object.keys(countRates).forEach((key) => {
      const c = countRates[key]
      const s = sumRates[key]
      if (c > 0 && s !== undefined) {
        result[key] = s / c
      }
    })
    return result
  }

  /** Extract a time-series sparkline across frames in the ring buffer for L3 Drawer. */
  getCounterRateHistory(candidates: string | string[], filter?: LabelFilter): Array<{ ts: number; value: number }> {
    if (this.frames.length < 2) return []
    const name = this.resolveMetricName(Array.isArray(candidates) ? candidates : [candidates])
    if (!name) return []

    const points: Array<{ ts: number; value: number }> = []
    for (let idx = 1; idx < this.frames.length; idx += 1) {
      const prev = this.frames[idx - 1]
      const curr = this.frames[idx]
      const dtSec = (curr.ts - prev.ts) / 1000
      if (dtSec <= 0) continue

      const prevSamples = prev.metrics.get(name) || []
      const currSamples = curr.metrics.get(name) || []
      const prevMap = new Map<string, number>()
      for (let i = 0; i < prevSamples.length; i += 1) {
        prevMap.set(prevSamples[i].labelKey, prevSamples[i].value)
      }

      let delta = 0
      for (let i = 0; i < currSamples.length; i += 1) {
        const s = currSamples[i]
        if (!matchesFilter(s.labels, filter)) continue
        const pv = prevMap.get(s.labelKey)
        if (pv !== undefined) {
          delta += s.value >= pv ? s.value - pv : s.value
        }
      }
      points.push({ ts: curr.ts, value: delta / dtSec })
    }
    return points
  }

  /** Extract a gauge time-series sparkline across all frames in the ring buffer. */
  getGaugeHistory(candidates: string | string[], filter?: LabelFilter): Array<{ ts: number; value: number }> {
    const name = this.resolveMetricName(Array.isArray(candidates) ? candidates : [candidates])
    if (!name) return []

    const points: Array<{ ts: number; value: number }> = []
    for (let idx = 0; idx < this.frames.length; idx += 1) {
      const frame = this.frames[idx]
      const samples = frame.metrics.get(name) || []
      let sum = 0
      let matched = false
      for (let i = 0; i < samples.length; i += 1) {
        if (!matchesFilter(samples[i].labels, filter)) continue
        if (Number.isFinite(samples[i].value)) {
          sum += samples[i].value
          matched = true
        }
      }
      if (matched) {
        points.push({ ts: frame.ts, value: sum })
      }
    }
    return points
  }
}
