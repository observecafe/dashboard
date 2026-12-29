<template>
  <div class="cache-matrix">
    <template v-if="caches.length > 0">
      <div v-for="c in caches" :key="c.type" class="cache-row">
        <div class="cache-row__head tabular">
          <span class="cache-row__name">{{ c.label }}</span>
          <span class="cache-row__vals">
            <strong :style="{ color: WATERMARK_STYLES[c.level].text }">
              {{ c.hitRatePct !== null ? `${c.hitRatePct.toFixed(1)}%` : '—' }}
            </strong>
            <span class="cache-row__size">{{ formatSize(c) }}</span>
          </span>
        </div>
        <WatermarkBar :percent="c.hitRatePct" :level="c.level" :height="5" />
      </div>
    </template>
    <div v-else class="cache-matrix__empty">—</div>
  </div>
</template>

<script setup lang="ts">
  import type { CacheRow } from '../../types'
  import { formatBytesCompact, WATERMARK_STYLES } from '../../spec/watermarks'
  import WatermarkBar from '../primitives/WatermarkBar.vue'

  defineProps<{
    caches: CacheRow[]
  }>()

  function formatSize(c: CacheRow): string {
    if (c.bytes === null) return ''
    if (c.capacityBytes && c.capacityBytes > 0) {
      return `${formatBytesCompact(c.bytes)}/${formatBytesCompact(c.capacityBytes)}`
    }
    return formatBytesCompact(c.bytes)
  }
</script>

<style scoped lang="less">
  .cache-matrix {
    display: flex;
    flex-direction: column;
    gap: 5px;
  }

  .cache-row__head {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    font-size: 10.5px;
    margin-bottom: 2px;
    gap: 3px;
    min-width: 0;
  }

  .cache-row__name {
    color: var(--gpt-brand-700, #5a4a70);
    font-weight: 600;
    flex: 1 1 auto;
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .cache-row__vals {
    display: inline-flex;
    align-items: baseline;
    gap: 3px;
    white-space: nowrap;
    flex-shrink: 0;
  }

  .cache-row__size {
    font-size: 9.5px;
    color: var(--gpt-text-secondary, #8b7ba8);
  }

  .cache-matrix__empty {
    font-size: 11px;
    color: var(--gpt-text-secondary, #8b7ba8);
    text-align: center;
    padding: 12px 0;
  }

  .tabular {
    font-variant-numeric: tabular-nums;
  }
</style>
