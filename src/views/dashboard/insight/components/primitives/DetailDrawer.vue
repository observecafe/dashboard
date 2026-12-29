<template>
  <a-drawer
    :visible="visible"
    :width="440"
    :footer="false"
    popup-container=".insight-page"
    unmount-on-close
    @cancel="$emit('close')"
  >
    <template #title>
      <div class="drawer-head">
        <div class="drawer-head__row">
          <span class="drawer-head__title">{{ displayTitle }}</span>
          <span
            v-if="level !== null"
            class="drawer-head__pill"
            :style="{
              background: WATERMARK_STYLES[level].bg,
              color: WATERMARK_STYLES[level].text,
              borderColor: WATERMARK_STYLES[level].border,
            }"
          >
            {{ $t(`insight.watermark.${level}`) }}
          </span>
        </div>
        <div v-if="spec?.crate" class="drawer-head__crate">{{ spec.crate }}</div>
      </div>
    </template>

    <div class="drawer-content">
      <p v-if="displayDesc" class="drawer-desc">{{ displayDesc }}</p>

      <!-- Live Sparkline Chart (2h adaptive sessionStorage ring buffer, true time X-axis + hover crosshair) -->
      <div v-if="hasTrendSupport" class="drawer-card">
        <div class="drawer-card__head">
          <div class="drawer-card__title-group">
            <span class="drawer-card__title">{{ $t('insight.drawer.trendTitle') }}</span>
            <span v-if="trendMetricLabel" class="drawer-card__metric">{{ trendMetricLabel }}</span>
          </div>
          <span class="drawer-card__sub tabular">
            {{ trendWindowLabel }}
          </span>
        </div>

        <div v-if="plottedPoints.length >= 2" class="drawer-chart-wrap">
          <div class="drawer-chart-stage" @mousemove="onChartMouseMove" @mouseleave="hoveredIndex = null">
            <svg
              ref="chartSvgRef"
              class="drawer-sparkline"
              :viewBox="`0 0 ${SVG_W} ${SVG_H}`"
              preserveAspectRatio="none"
            >
              <defs>
                <linearGradient id="insight-drawer-grad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" :stop-color="chartStroke" stop-opacity="0.22" />
                  <stop offset="100%" :stop-color="chartStroke" stop-opacity="0.01" />
                </linearGradient>
              </defs>
              <line
                :x1="PAD_L"
                :y1="PAD_T"
                :x2="SVG_W - PAD_R"
                :y2="PAD_T"
                stroke="rgba(71,52,96,0.08)"
                stroke-dasharray="3 3"
              />
              <line
                :x1="PAD_L"
                :y1="PAD_T + PLOT_H / 2"
                :x2="SVG_W - PAD_R"
                :y2="PAD_T + PLOT_H / 2"
                stroke="rgba(71,52,96,0.08)"
                stroke-dasharray="3 3"
              />
              <line :x1="PAD_L" :y1="PLOT_BOTTOM" :x2="SVG_W - PAD_R" :y2="PLOT_BOTTOM" stroke="rgba(71,52,96,0.08)" />
              <polygon :points="areaPolygonPoints" fill="url(#insight-drawer-grad)" />
              <polyline
                :points="sparklineCoords"
                fill="none"
                :stroke="chartStroke"
                stroke-width="2"
                stroke-linejoin="round"
                stroke-linecap="round"
              />
              <!-- Hover crosshair + active point -->
              <line
                v-if="hoveredPoint"
                :x1="hoveredPoint.x"
                :y1="PAD_T - 2"
                :x2="hoveredPoint.x"
                :y2="PLOT_BOTTOM"
                :stroke="chartStroke"
                stroke-opacity="0.45"
                stroke-width="1"
                stroke-dasharray="2 2"
              />
              <circle
                v-if="hoveredPoint"
                :cx="hoveredPoint.x"
                :cy="hoveredPoint.y"
                r="3.5"
                fill="#ffffff"
                :stroke="chartStroke"
                stroke-width="2"
              />
            </svg>

            <!-- Floating Hover Tooltip -->
            <div v-if="hoveredPoint" class="drawer-chart-tooltip tabular" :style="tooltipStyle">
              <span class="drawer-chart-tooltip__ts">{{ formatTimeSec(hoveredPoint.ts) }}</span>
              <strong class="drawer-chart-tooltip__val" :style="{ color: chartStroke }">
                {{ formatTrendVal(hoveredPoint.value) }}
              </strong>
            </div>
          </div>

          <div class="drawer-chart-range tabular">
            <span>min {{ formatTrendVal(minTrend) }}</span>
            <span>latest {{ formatTrendVal(latestTrend) }}</span>
            <span>max {{ formatTrendVal(maxTrend) }}</span>
          </div>
        </div>
        <div v-else class="drawer-chart-empty">{{ $t('insight.drawer.noTrend') }}</div>
      </div>

      <!-- Metric Breakdown Rows -->
      <div v-if="rows.length > 0" class="drawer-table">
        <div class="drawer-table__head">{{ $t('insight.drawer.details') }}</div>
        <div class="drawer-table__body">
          <div v-for="r in rows" :key="r.label" class="drawer-table__row tabular">
            <span class="drawer-table__k">{{ r.label }}</span>
            <a
              v-if="r.href"
              :href="r.href"
              target="_blank"
              rel="noopener noreferrer"
              class="drawer-table__v drawer-table__link"
            >
              {{ r.value }} ↗
            </a>
            <span
              v-else
              class="drawer-table__v"
              :style="r.level !== undefined && r.level >= 3 ? { color: WATERMARK_STYLES[r.level].text } : undefined"
            >
              {{ r.value }}
            </span>
          </div>
        </div>
      </div>

      <!-- Active queries from process_list when inspecting F2 -->
      <div v-if="moduleId === 'F2' && runningQueries.length > 0" class="drawer-table">
        <div class="drawer-table__head">{{ $t('insight.drawer.activeQueries') }}</div>
        <div class="drawer-table__body">
          <div v-for="q in runningQueries" :key="q.id" class="drawer-query-row">
            <div class="drawer-query-row__top tabular">
              <span class="drawer-query-row__client">{{ q.client || q.id }}</span>
              <span class="drawer-query-row__time">{{ formatDurationMs(q.elapsedMs) }}</span>
            </div>
            <code class="drawer-query-row__sql">{{ q.query }}</code>
          </div>
        </div>
      </div>

      <!-- Underlying PromQL / SQL -->
      <div v-if="spec?.promql" class="drawer-code-box">
        <div class="drawer-code-box__label">{{ $t('insight.drawer.underlying') }}</div>
        <pre class="drawer-code-box__pre">{{ spec.promql }}</pre>
      </div>

      <!-- Actions -->
      <div class="drawer-actions">
        <a-button type="outline" size="small" long @click="openPerses">
          {{ $t('insight.drawer.openPerses') }} ↗
        </a-button>
      </div>
    </div>
  </a-drawer>
</template>

<script setup lang="ts">
  import { computed, ref, watch } from 'vue'
  import { useI18n } from 'vue-i18n'
  import { useRouter } from 'vue-router'
  import { useDateTimeFormat } from '@/hooks/use-date-time-format'
  import type { DetailMetricRow, TrendPoint, WatermarkLevel } from '../../types'
  import { MODULE_SPECS } from '../../spec/modules'
  import {
    formatBytes,
    formatBytesPerSec,
    formatCompactNumber,
    formatDurationMs,
    formatPercent,
    WATERMARK_STYLES,
  } from '../../spec/watermarks'

  const SVG_W = 360
  const SVG_H = 104
  const PAD_L = 6
  const PAD_R = 6
  const PAD_T = 10
  const PAD_B = 10
  const PLOT_W = SVG_W - PAD_L - PAD_R
  const PLOT_H = SVG_H - PAD_T - PAD_B
  const PLOT_BOTTOM = PAD_T + PLOT_H

  const props = defineProps<{
    visible: boolean
    moduleId: string | null
    level: WatermarkLevel | null
    rows: DetailMetricRow[]
    runningQueries: Array<{ id: string; query: string; elapsedMs: number; client: string }>
    trendPoints: TrendPoint[]
  }>()

  const emit = defineEmits<{
    (e: 'close'): void
  }>()

  const { locale, t } = useI18n()
  const router = useRouter()
  const { formatTime } = useDateTimeFormat()

  const chartSvgRef = ref<SVGSVGElement | null>(null)
  const hoveredIndex = ref<number | null>(null)

  watch(
    () => props.moduleId,
    () => {
      hoveredIndex.value = null
    }
  )

  const spec = computed(() => (props.moduleId ? MODULE_SPECS[props.moduleId] : null))

  const displayTitle = computed(() => {
    if (!spec.value) return props.moduleId || ''
    return locale.value.startsWith('zh') ? spec.value.titleZh : spec.value.title
  })

  const displayDesc = computed(() => {
    if (!spec.value) return ''
    return locale.value.startsWith('zh') ? spec.value.descZh : spec.value.desc
  })

  const hasTrendSupport = computed(() => Boolean(spec.value?.trendMetric))

  const trendMetricLabel = computed(() => {
    const tm = spec.value?.trendMetric
    if (!tm) return ''
    return locale.value.startsWith('zh') ? tm.labelZh : tm.label
  })

  function formatTimeHM(ms: number): string {
    return formatTime(ms, 'TimestampMillisecond', 'HH:mm') || '--:--'
  }

  function formatTimeSec(ms: number): string {
    return formatTime(ms, 'TimestampMillisecond', 'HH:mm:ss') || '--:--:--'
  }

  const trendWindowLabel = computed(() => {
    const pts = props.trendPoints
    if (pts.length < 2) return t('insight.drawer.sessionBuffer')
    return `${formatTimeHM(pts[0].ts)} – ${formatTimeHM(pts[pts.length - 1].ts)} · ${pts.length} pts`
  })

  const minTrend = computed(() => (props.trendPoints.length ? Math.min(...props.trendPoints.map((p) => p.value)) : 0))
  const maxTrend = computed(() => (props.trendPoints.length ? Math.max(...props.trendPoints.map((p) => p.value)) : 0))
  const latestTrend = computed(() =>
    props.trendPoints.length ? props.trendPoints[props.trendPoints.length - 1].value : 0
  )

  function formatTrendVal(val: number): string {
    const unit = spec.value?.trendMetric?.unit || ''
    if (unit === 'B') return formatBytes(val)
    if (unit === 'B/s') return formatBytesPerSec(val)
    if (unit === 'ms') return formatDurationMs(val)
    if (unit === '%') return formatPercent(val, 1)
    return `${formatCompactNumber(val)}${unit ? ` ${unit}` : ''}`
  }

  const chartStroke = computed(() => {
    if (props.level !== null && props.level >= 5) return '#ea325f'
    if (props.level !== null && props.level >= 3) return '#f08c2e'
    return '#702fed'
  })

  interface PlottedPoint extends TrendPoint {
    x: number
    y: number
  }

  /** Map points using real timestamps on X-axis and padded non-negative bounds on Y-axis. */
  const plottedPoints = computed<PlottedPoint[]>(() => {
    const pts = props.trendPoints
    if (pts.length < 2) return []
    const tMin = pts[0].ts
    const tMax = pts[pts.length - 1].ts
    const tSpan = tMax - tMin
    const minVal = minTrend.value
    const maxVal = maxTrend.value
    const isFlat = Math.abs(maxVal - minVal) < 1e-9
    const pad = (maxVal - minVal) * 0.12
    const lo = minVal >= 0 ? Math.max(0, minVal - pad) : minVal - pad
    const hi = maxVal + pad

    return pts.map((p, i) => {
      const xRatio = tSpan > 0 ? (p.ts - tMin) / tSpan : i / (pts.length - 1)
      const x = PAD_L + xRatio * PLOT_W
      const y = isFlat ? PAD_T + PLOT_H / 2 : PLOT_BOTTOM - ((p.value - lo) / Math.max(hi - lo, 1e-6)) * PLOT_H
      return { ...p, x: Number(x.toFixed(1)), y: Number(y.toFixed(1)) }
    })
  })

  const sparklineCoords = computed(() => plottedPoints.value.map((p) => `${p.x},${p.y}`).join(' '))

  const areaPolygonPoints = computed(() => {
    const pts = plottedPoints.value
    if (pts.length < 2) return ''
    return `${pts[0].x},${PLOT_BOTTOM} ${sparklineCoords.value} ${pts[pts.length - 1].x},${PLOT_BOTTOM}`
  })

  const hoveredPoint = computed<PlottedPoint | null>(() => {
    if (hoveredIndex.value === null) return null
    return plottedPoints.value[hoveredIndex.value] ?? null
  })

  const tooltipStyle = computed(() => {
    const pt = hoveredPoint.value
    if (!pt) return {}
    const pct = (pt.x / SVG_W) * 100
    const clampedPct = Math.max(18, Math.min(82, pct))
    return { left: `${clampedPct.toFixed(1)}%` }
  })

  function onChartMouseMove(e: MouseEvent) {
    const svg = chartSvgRef.value
    const pts = plottedPoints.value
    if (!svg || pts.length < 2) return
    const rect = svg.getBoundingClientRect()
    if (rect.width <= 0) return
    const svgX = ((e.clientX - rect.left) / rect.width) * SVG_W
    let bestIdx = 0
    let bestDist = Infinity
    for (let i = 0; i < pts.length; i += 1) {
      const dist = Math.abs(pts[i].x - svgX)
      if (dist < bestDist) {
        bestDist = dist
        bestIdx = i
      }
    }
    hoveredIndex.value = bestIdx
  }

  function openPerses() {
    emit('close')
    router.push({ name: 'perses' })
  }
</script>

<style scoped lang="less">
  .drawer-head {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .drawer-head__row {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .drawer-head__title {
    font-size: 14px;
    font-weight: 700;
    color: var(--gpt-main-dark, #473460);
  }

  .drawer-head__pill {
    font-size: 11px;
    font-weight: 600;
    padding: 1px 8px;
    border-radius: 999px;
    border: 1px solid transparent;
  }

  .drawer-head__crate {
    font-size: 11px;
    font-weight: 400;
    color: var(--gpt-text-secondary, #8b7ba8);
    font-family: var(--font-mono, monospace);
  }

  .drawer-content {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .drawer-desc {
    margin: 0;
    font-size: 12px;
    color: var(--gpt-brand-700, #5a4a70);
    line-height: 1.55;
  }

  .drawer-card {
    background: #fafafa;
    border: 1px solid rgba(71, 52, 96, 0.1);
    border-radius: 8px;
    padding: 10px 12px;
  }

  .drawer-card__head {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 8px;
    margin-bottom: 8px;
  }

  .drawer-card__title-group {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }

  .drawer-card__title {
    font-size: 12px;
    font-weight: 700;
    color: var(--gpt-main-dark, #473460);
  }

  .drawer-card__metric {
    font-size: 11px;
    font-weight: 600;
    color: var(--gpt-main-purple, #702fed);
  }

  .drawer-card__sub {
    font-size: 11px;
    color: var(--gpt-text-secondary, #8b7ba8);
    white-space: nowrap;
  }

  .drawer-chart-stage {
    position: relative;
    cursor: crosshair;
  }

  .drawer-sparkline {
    width: 100%;
    height: 104px;
    display: block;
  }

  .drawer-chart-tooltip {
    position: absolute;
    top: 2px;
    transform: translateX(-50%);
    pointer-events: none;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 2px 7px;
    border-radius: 4px;
    background: rgba(255, 255, 255, 0.96);
    border: 1px solid rgba(71, 52, 96, 0.16);
    box-shadow: 0 2px 6px rgba(71, 52, 96, 0.12);
    font-size: 11px;
    white-space: nowrap;
    z-index: 2;
  }

  .drawer-chart-tooltip__ts {
    color: var(--gpt-text-secondary, #8b7ba8);
  }

  .drawer-chart-tooltip__val {
    font-weight: 700;
  }

  .drawer-chart-range {
    display: flex;
    justify-content: space-between;
    font-size: 11px;
    color: var(--gpt-text-secondary, #8b7ba8);
    margin-top: 4px;
  }

  .drawer-chart-empty {
    height: 92px;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 12px;
    color: var(--gpt-text-secondary, #8b7ba8);
  }

  .drawer-table {
    border: 1px solid rgba(71, 52, 96, 0.1);
    border-radius: 8px;
    overflow: hidden;
    background: #ffffff;
  }

  .drawer-table__head {
    padding: 7px 12px;
    font-size: 12px;
    font-weight: 700;
    color: var(--gpt-main-dark, #473460);
    background: #f5f3f8;
    border-bottom: 1px solid rgba(71, 52, 96, 0.08);
  }

  .drawer-table__row {
    display: flex;
    justify-content: space-between;
    gap: 10px;
    padding: 7px 12px;
    font-size: 12px;
    border-bottom: 1px solid rgba(71, 52, 96, 0.06);

    &:last-child {
      border-bottom: none;
    }
  }

  .drawer-table__k {
    color: var(--gpt-text-secondary, #8b7ba8);
  }

  .drawer-table__v {
    color: var(--gpt-main-dark, #473460);
    font-weight: 600;
    text-align: right;
  }

  .drawer-table__link {
    color: var(--gpt-main-purple, #702fed);
    text-decoration: none;

    &:hover {
      text-decoration: underline;
    }
  }

  .drawer-query-row {
    padding: 8px 12px;
    border-bottom: 1px solid rgba(71, 52, 96, 0.06);

    &:last-child {
      border-bottom: none;
    }
  }

  .drawer-query-row__top {
    display: flex;
    justify-content: space-between;
    font-size: 11px;
    margin-bottom: 4px;
  }

  .drawer-query-row__client {
    color: var(--gpt-text-secondary, #8b7ba8);
  }

  .drawer-query-row__time {
    font-weight: 700;
    color: var(--gpt-main-purple, #702fed);
  }

  .drawer-query-row__sql {
    display: block;
    font-size: 11px;
    font-family: var(--font-mono, monospace);
    color: var(--gpt-main-dark, #473460);
    white-space: pre-wrap;
    word-break: break-all;
  }

  .drawer-code-box {
    background: #fafafa;
    border: 1px solid rgba(71, 52, 96, 0.12);
    border-radius: 8px;
    padding: 10px 12px;
  }

  .drawer-code-box__label {
    font-size: 11px;
    font-weight: 600;
    color: var(--gpt-text-secondary, #8b7ba8);
    margin-bottom: 4px;
  }

  .drawer-code-box__pre {
    margin: 0;
    font-size: 11px;
    font-family: var(--font-mono, monospace);
    color: var(--gpt-main-dark, #473460);
    white-space: pre-wrap;
    word-break: break-all;
    line-height: 1.5;
  }

  .drawer-actions {
    display: flex;
    gap: 8px;
    padding-top: 4px;
  }

  .tabular {
    font-variant-numeric: tabular-nums;
  }
</style>
