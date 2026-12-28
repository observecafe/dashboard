<template>
  <div class="worker-grid" :style="{ gridTemplateColumns: `repeat(${colCount}, minmax(0, 1fr))` }">
    <template v-if="workers.length > 0">
      <a-tooltip v-for="w in workers" :key="w.worker" mini :content="workerTooltip(w)">
        <div
          class="worker-cell tabular"
          :style="{
            background: WATERMARK_STYLES[w.level].bg,
            borderColor: WATERMARK_STYLES[w.level].border,
            color: WATERMARK_STYLES[w.level].text,
          }"
        >
          {{ w.stalling ? '⚠' : `W${w.worker}` }}
        </div>
      </a-tooltip>
    </template>
    <div v-else class="worker-grid__empty">—</div>
  </div>
</template>

<script setup lang="ts">
  import { computed } from 'vue'
  import type { WorkerCell } from '../../types'
  import { formatDurationMs, WATERMARK_STYLES } from '../../spec/watermarks'

  const props = defineProps<{
    workers: WorkerCell[]
  }>()

  const colCount = computed(() => {
    const n = props.workers.length
    if (n === 0) return 1
    if (n <= 8) return Math.max(4, n)
    return 8
  })

  function workerTooltip(w: WorkerCell): string {
    const parts = [`Worker #${w.worker}`]
    if (w.waitP99Ms !== null) parts.push(`Wait P99: ${formatDurationMs(w.waitP99Ms)}`)
    if (w.regions !== null) parts.push(`Regions: ${w.regions}`)
    if (w.inflightBatches !== null) parts.push(`In-flight: ${w.inflightBatches}`)
    if (w.stalling) parts.push('WRITE STALL')
    return parts.join(' · ')
  }
</script>

<style scoped lang="less">
  .worker-grid {
    display: grid;
    gap: 4px;
    margin: 4px 0;
  }

  .worker-cell {
    height: 22px;
    border-radius: 4px;
    border: 1px solid transparent;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 10px;
    font-weight: 700;
    transition: background-color 0.25s ease, border-color 0.25s ease;
  }

  .worker-grid__empty {
    height: 22px;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 11px;
    color: var(--gpt-text-secondary, #8b7ba8);
    background: #fafafa;
    border-radius: 4px;
    border: 1px dashed rgba(71, 52, 96, 0.12);
  }

  .tabular {
    font-variant-numeric: tabular-nums;
  }
</style>
