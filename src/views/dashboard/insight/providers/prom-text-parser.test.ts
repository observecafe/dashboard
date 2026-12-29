import { describe, expect, it } from 'vitest'
import { computeHistogramQuantile, MetricsRingBuffer, parsePrometheusText } from './prom-text-parser'

const SAMPLE_FRAME_1 = `
# HELP greptime_table_operator_ingest_rows table operator ingest rows
# TYPE greptime_table_operator_ingest_rows counter
greptime_table_operator_ingest_rows{db="public"} 1000
greptime_table_operator_ingest_rows{db="metrics"} 500
greptime_mito_write_buffer_bytes 524288000
greptime_mito_write_stage_elapsed_bucket{stage="write_wal",le="0.005"} 10
greptime_mito_write_stage_elapsed_bucket{stage="write_wal",le="0.01"} 20
greptime_mito_write_stage_elapsed_bucket{stage="write_wal",le="+Inf"} 20
greptime_mito_write_stage_elapsed_sum{stage="write_wal"} 0.08
greptime_mito_write_stage_elapsed_count{stage="write_wal"} 20
greptime_mito_write_stage_elapsed_sum{stage="write_memtable"} 0.02
greptime_mito_write_stage_elapsed_count{stage="write_memtable"} 20
greptime_servers_http_requests_elapsed_count{method="POST",path="/v1/sql",code="200"} 100
`

const SAMPLE_FRAME_2 = `
greptime_table_operator_ingest_rows{db="public"} 3000
greptime_table_operator_ingest_rows{db="metrics"} 1500
greptime_mito_write_buffer_bytes 629145600
greptime_mito_write_stage_elapsed_bucket{stage="write_wal",le="0.005"} 30
greptime_mito_write_stage_elapsed_bucket{stage="write_wal",le="0.01"} 120
greptime_mito_write_stage_elapsed_bucket{stage="write_wal",le="+Inf"} 120
greptime_mito_write_stage_elapsed_sum{stage="write_wal"} 0.78
greptime_mito_write_stage_elapsed_count{stage="write_wal"} 120
greptime_mito_write_stage_elapsed_sum{stage="write_memtable"} 0.22
greptime_mito_write_stage_elapsed_count{stage="write_memtable"} 120
greptime_servers_http_requests_elapsed_count{method="POST",path="/v1/sql",code="200"} 150
`

describe('parsePrometheusText', () => {
  it('parses labels, escaped characters, scientific notation, and skips comments', () => {
    const snap = parsePrometheusText(
      `# comment\nmetric_a{path="/v1/sql",msg="a\\"b"} 1.5e+03 1700000000\nmetric_b +Inf\n`,
      1000
    )
    expect(snap.metrics.get('metric_a')).toHaveLength(1)
    expect(snap.metrics.get('metric_a')?.[0].value).toBe(1500)
    expect(snap.metrics.get('metric_a')?.[0].labels).toEqual({ path: '/v1/sql', msg: 'a"b' })
    expect(snap.metrics.get('metric_b')?.[0].value).toBe(Number.POSITIVE_INFINITY)
  })
})

describe('computeHistogramQuantile', () => {
  it('interpolates quantiles linearly matching Prometheus histogram_quantile', () => {
    const buckets = [
      { le: 0.005, count: 20 },
      { le: 0.01, count: 100 },
      { le: Number.POSITIVE_INFINITY, count: 100 },
    ]
    // rank for p90 = 90 -> 70/80 across [0.005, 0.01] = 0.005 + 0.005 * 0.875 = 0.009375
    expect(computeHistogramQuantile(buckets, 0.9)).toBeCloseTo(0.009375, 6)
  })
})

describe('MetricsRingBuffer', () => {
  it('computes gauge sums, counter rates, histogram averages, quantiles, and reset safety', () => {
    const buf = new MetricsRingBuffer(10)
    buf.push(parsePrometheusText(SAMPLE_FRAME_1, 10_000))
    expect(buf.getGaugeSum('greptime_mito_write_buffer_bytes')).toBe(524288000)
    // Only 1 frame -> rate is null until 2nd sample arrives
    expect(buf.getCounterRate('greptime_table_operator_ingest_rows')).toBeNull()

    buf.push(parsePrometheusText(SAMPLE_FRAME_2, 20_000)) // 10s elapsed
    // (3000-1000 + 1500-500) / 10 = 300 rows/s
    expect(buf.getCounterRate('greptime_table_operator_ingest_rows')).toBeCloseTo(300, 4)

    // Filter by label
    expect(buf.getCounterRate('greptime_table_operator_ingest_rows', { db: 'public' })).toBeCloseTo(200, 4)

    // Histogram averages by stage:
    // write_wal: (0.78 - 0.08) / (120 - 20) = 0.007s
    // write_memtable: (0.22 - 0.02) / (120 - 20) = 0.002s
    const avgs = buf.getHistogramAvgByLabel('greptime_mito_write_stage_elapsed', 'stage')
    expect(avgs.write_wal).toBeCloseTo(0.007, 6)
    expect(avgs.write_memtable).toBeCloseTo(0.002, 6)

    // Histogram quantile p90 on write_wal delta buckets: [le=0.005: 20, le=0.01: 100, +Inf: 100] -> 0.009375s
    const p90 = buf.getHistogramQuantile('greptime_mito_write_stage_elapsed', 0.9, { stage: 'write_wal' })
    expect(p90).toBeCloseTo(0.009375, 6)

    // Counter reset safety (simulate restart where counter drops to 500)
    const bufReset = new MetricsRingBuffer(10)
    bufReset.push(parsePrometheusText('my_counter 2000\n', 1000))
    bufReset.push(parsePrometheusText('my_counter 500\n', 11_000))
    expect(bufReset.getCounterRate('my_counter')).toBeCloseTo(50, 4)

    // History sparkline extraction
    expect(buf.getCounterRateHistory('greptime_table_operator_ingest_rows')).toHaveLength(1)
    expect(buf.getGaugeHistory('greptime_mito_write_buffer_bytes')).toHaveLength(2)
  })
})
