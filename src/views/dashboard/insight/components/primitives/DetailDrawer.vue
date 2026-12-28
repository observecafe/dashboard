<template>
  <a-drawer :visible="visible" :width="440" :footer="false" unmount-on-close @cancel="$emit('close')">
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

      <!-- Live Sparkline Chart (hidden for SQL-only snapshots without trend metrics) -->
      <div v-if="hasTrendSupport" class="drawer-card">
        <div class="drawer-card__head">
          <span class="drawer-card__title">{{ $t('insight.drawer.trendTitle') }}</span>
          <span class="drawer-card__sub">
            {{ activeSource === 'promql' ? $t('insight.drawer.promqlRange') : $t('insight.drawer.sessionBuffer') }}
          </span>
        </div>
        <div v-if="trendLoading" class="drawer-chart-empty">
          <a-spin :size="18" />
        </div>
        <div v-else-if="trendPoints.length >= 2" class="drawer-chart-wrap">
          <svg class="drawer-sparkline" viewBox="0 0 360 104" preserveAspectRatio="none">
            <defs>
              <linearGradient id="insight-drawer-grad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" :stop-color="chartStroke" stop-opacity="0.22" />
                <stop offset="100%" :stop-color="chartStroke" stop-opacity="0.01" />
              </linearGradient>
            </defs>
            <line x1="6" y1="22" x2="354" y2="22" stroke="rgba(71,52,96,0.08)" stroke-dasharray="3 3" />
            <line x1="6" y1="58" x2="354" y2="58" stroke="rgba(71,52,96,0.08)" stroke-dasharray="3 3" />
            <polygon :points="`6,94 ${sparklineCoords} 354,94`" fill="url(#insight-drawer-grad)" />
            <polyline
              :points="sparklineCoords"
              fill="none"
              :stroke="chartStroke"
              stroke-width="2"
              stroke-linejoin="round"
            />
          </svg>
          <div class="drawer-chart-range tabular">
            <span>min {{ formatCompactNumber(minTrend) }}</span>
            <span>latest {{ formatCompactNumber(latestTrend) }} {{ spec?.trendMetric?.unit || '' }}</span>
            <span>max {{ formatCompactNumber(maxTrend) }}</span>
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
            <span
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
        <a-button v-if="canOpenMetrics" type="primary" size="small" long @click="openInMetrics">
          {{ $t('insight.drawer.openMetrics') }} ↗
        </a-button>
        <a-button type="outline" size="small" long @click="openPerses">
          {{ $t('insight.drawer.openPerses') }} ↗
        </a-button>
      </div>
    </div>
  </a-drawer>
</template>

<script setup lang="ts">
  import { computed } from 'vue'
  import { useI18n } from 'vue-i18n'
  import { useRouter } from 'vue-router'
  import { buildMetricsQueryLocation } from '@/observability/deep-links'
  import type { ActiveSourceKind, DetailMetricRow, TrendPoint, WatermarkLevel } from '../../types'
  import { MODULE_SPECS } from '../../spec/modules'
  import { formatCompactNumber, formatDurationMs, WATERMARK_STYLES } from '../../spec/watermarks'

  const props = defineProps<{
    visible: boolean
    moduleId: string | null
    level: WatermarkLevel | null
    rows: DetailMetricRow[]
    runningQueries: Array<{ id: string; query: string; elapsedMs: number; client: string }>
    trendPoints: TrendPoint[]
    trendLoading: boolean
    activeSource: ActiveSourceKind
  }>()

  const emit = defineEmits<{
    (e: 'close'): void
  }>()

  const { locale } = useI18n()
  const router = useRouter()

  const spec = computed(() => (props.moduleId ? MODULE_SPECS[props.moduleId] : null))

  const displayTitle = computed(() => {
    if (!spec.value) return props.moduleId || ''
    return locale.value.startsWith('zh') ? spec.value.titleZh : spec.value.title
  })

  const displayDesc = computed(() => {
    if (!spec.value) return ''
    return locale.value.startsWith('zh') ? spec.value.descZh : spec.value.desc
  })

  const firstPromql = computed(() => {
    if (!spec.value?.promql) return ''
    const first = spec.value.promql.split('\n')[0].trim()
    return first.toUpperCase().startsWith('SELECT') ? '' : first
  })

  const canOpenMetrics = computed(() => Boolean(firstPromql.value))
  const hasTrendSupport = computed(() => Boolean(firstPromql.value || spec.value?.trendMetric))

  const minTrend = computed(() => (props.trendPoints.length ? Math.min(...props.trendPoints.map((p) => p.value)) : 0))
  const maxTrend = computed(() => (props.trendPoints.length ? Math.max(...props.trendPoints.map((p) => p.value)) : 0))
  const latestTrend = computed(() =>
    props.trendPoints.length ? props.trendPoints[props.trendPoints.length - 1].value : 0
  )

  const chartStroke = computed(() => {
    if (props.level !== null && props.level >= 5) return '#ea325f'
    if (props.level !== null && props.level >= 3) return '#f08c2e'
    return '#702fed'
  })

  const sparklineCoords = computed(() => {
    const pts = props.trendPoints
    if (pts.length < 2) return ''
    const lo = minTrend.value * 0.92
    const hi = Math.max(maxTrend.value * 1.08, lo + 1e-6)
    return pts
      .map((p, i) => {
        const x = 6 + (i / (pts.length - 1)) * 348
        const y = 90 - ((p.value - lo) / (hi - lo)) * 78
        return `${x.toFixed(1)},${y.toFixed(1)}`
      })
      .join(' ')
  })

  function openInMetrics() {
    if (!firstPromql.value) return
    emit('close')
    router.push(
      buildMetricsQueryLocation({
        promql: firstPromql.value,
        timeLength: 60,
      })
    )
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
    align-items: center;
    margin-bottom: 8px;
  }

  .drawer-card__title {
    font-size: 12px;
    font-weight: 700;
    color: var(--gpt-main-dark, #473460);
  }

  .drawer-card__sub {
    font-size: 11px;
    color: var(--gpt-text-secondary, #8b7ba8);
  }

  .drawer-sparkline {
    width: 100%;
    height: 100px;
    display: block;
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
