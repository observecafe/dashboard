<template>
  <div class="role-container">
    <div class="role-header">
      <span class="role-header__title">{{ $t('insight.section.ingress') }}</span>
      <span class="health-dot" :style="{ background: WATERMARK_STYLES[data.level].bar }" />
    </div>
    <div class="role-body role-body--stack">
      <SubModuleCard
        card-id="card-ingress-write"
        class="ingress-card ingress-card--write"
        @select="$emit('select', 'ingress')"
      >
        <div>
          <div class="card-top">
            <span class="card-label">{{ $t('insight.ingress.totalWrite') }}</span>
            <span class="tag-write">WRITE</span>
          </div>
          <div class="hero-num tabular">
            {{ isSampling ? '...' : formatCompactNumber(data.totalWriteRows) }}
            <span class="hero-unit">rows/s</span>
          </div>
        </div>
        <div class="kv-list ingress-kv-list tabular">
          <div class="kv-row">
            <span class="kv-k">Prom RW</span>
            <span class="kv-v">{{ formatRate(data.prwSamples) }}</span>
          </div>
          <div class="kv-row">
            <span class="kv-k">OTLP (M/L/T)</span>
            <span class="kv-v">{{ formatRate(data.otlpRows) }}</span>
          </div>
          <div class="kv-row">
            <span class="kv-k">Logs / Loki / ES</span>
            <span class="kv-v">{{ formatRate(data.logsDocs) }}</span>
          </div>
          <div class="kv-row">
            <span class="kv-k">SQL / Influx / gRPC</span>
            <span class="kv-v">{{ formatRate(data.grpcInfluxRows) }}</span>
          </div>
        </div>
      </SubModuleCard>

      <SubModuleCard
        card-id="card-ingress-read"
        class="ingress-card ingress-card--read"
        :level="p99Level >= 3 ? p99Level : 0"
        :flashing="flashingCardId === 'card-ingress-read'"
        @select="$emit('select', 'ingress_read')"
      >
        <div>
          <div class="card-top">
            <span class="card-label">{{ $t('insight.ingress.totalRead') }}</span>
            <span class="tag-read">READ</span>
          </div>
          <div class="hero-num tabular">
            {{ isSampling ? '...' : formatCompactNumber(data.totalReadQps) }}
            <span class="hero-unit">req/s</span>
          </div>
        </div>
        <div class="kv-row kv-row--divider tabular">
          <span class="kv-k">{{ $t('insight.ingress.queryP99') }}</span>
          <span class="kv-v kv-v--bold" :style="{ color: WATERMARK_STYLES[p99Level].text }">
            {{ formatDurationMs(data.queryP99Ms) }}
          </span>
        </div>
      </SubModuleCard>

      <SubModuleCard
        card-id="card-ingress-err"
        class="ingress-card ingress-card--err"
        :level="data.errorLevel"
        :flashing="flashingCardId === 'card-ingress-err'"
        @select="$emit('select', 'ingress_error')"
      >
        <div class="kv-row tabular">
          <span class="kv-k">{{ $t('insight.ingress.errorRate') }}</span>
          <span class="kv-v kv-v--bold" :style="{ color: WATERMARK_STYLES[data.errorLevel].text }">
            {{ formatRate(data.userErrorRate) }}
          </span>
        </div>
        <div class="stack-xs kv-row--divider tabular">
          <span class="kv-k">{{ $t('insight.ingress.connections') }}</span>
          <div class="kv-row">
            <span class="kv-k">MySQL</span>
            <span class="kv-v">{{ data.mysqlConns ?? '—' }}</span>
          </div>
          <div class="kv-row">
            <span class="kv-k">PG</span>
            <span class="kv-v">{{ data.pgConns ?? '—' }}</span>
          </div>
        </div>
      </SubModuleCard>
    </div>
  </div>
</template>

<script setup lang="ts">
  import { computed } from 'vue'
  import type { IngressData } from '../../types'
  import {
    formatCompactNumber,
    formatDurationMs,
    formatRate,
    getLatencyLevel,
    WATERMARK_STYLES,
  } from '../../spec/watermarks'
  import SubModuleCard from '../module/SubModuleCard.vue'

  const props = defineProps<{
    data: IngressData
    isSampling: boolean
    flashingCardId: string | null
  }>()

  defineEmits<{
    (e: 'select', moduleId: string): void
  }>()

  const p99Level = computed(() =>
    getLatencyLevel(props.data.queryP99Ms, { normal: 20, warn: 120, high: 300, critical: 600 })
  )
</script>

<style scoped lang="less">
  @import '../../styles/shared.less';

  .ingress-card {
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 12px;

    &--write {
      flex: 1.55;
    }

    &--read {
      flex: 0.95;
    }

    &--err {
      flex: 0.9;
    }
  }

  .ingress-kv-list {
    margin-top: 0;
    padding-top: 8px;
    border-top: 1px solid rgba(71, 52, 96, 0.08);
    gap: 6px;
  }
</style>
