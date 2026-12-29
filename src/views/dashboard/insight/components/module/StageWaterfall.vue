<template>
  <div class="waterfall">
    <div class="waterfall__track">
      <template v-if="segments.length > 0">
        <a-tooltip
          v-for="seg in segments"
          :key="seg.stage"
          mini
          :content="`${seg.stage}: ${formatDurationMs(seg.avgMs)} (${sharePct(seg.avgMs)}%)`"
        >
          <div
            class="waterfall__seg"
            :style="{
              width: `${Math.max(4, (seg.avgMs / totalSum) * 100).toFixed(1)}%`,
              background: seg.color,
            }"
          />
        </a-tooltip>
      </template>
      <div v-else class="waterfall__empty" />
    </div>
    <div class="waterfall__labels">
      <span v-for="lbl in displayLabels" :key="lbl">{{ lbl }}</span>
    </div>
  </div>
</template>

<script setup lang="ts">
  import { computed } from 'vue'
  import type { StageSegment } from '../../types'
  import { formatDurationMs } from '../../spec/watermarks'

  const props = defineProps<{
    segments: StageSegment[]
    fallbackLabels: string[]
  }>()

  const totalSum = computed(() => props.segments.reduce((acc, s) => acc + s.avgMs, 0) || 1)

  const displayLabels = computed(() => {
    if (props.segments.length >= 2) {
      // Keep dominant stages (>= 10% share, capped at 4) so narrow cards never jam 6 micro-truncated labels
      const dominant = props.segments.filter((s) => s.avgMs / totalSum.value >= 0.1).map((s) => s.label)
      if (dominant.length >= 2) return dominant.slice(0, 4)
      return [...props.segments]
        .sort((a, b) => b.avgMs - a.avgMs)
        .slice(0, 3)
        .map((s) => s.label)
    }
    return props.fallbackLabels.slice(0, 4)
  })

  function sharePct(val: number): string {
    return ((val / totalSum.value) * 100).toFixed(0)
  }
</script>

<style scoped lang="less">
  .waterfall__track {
    height: 11px;
    border-radius: 3px;
    overflow: hidden;
    display: flex;
    gap: 1px;
    background: #eeecf0;
  }

  .waterfall__seg {
    height: 100%;
    transition: width 0.3s ease;
  }

  .waterfall__empty {
    width: 100%;
    height: 100%;
    background: #eeecf0;
  }

  .waterfall__labels {
    display: flex;
    justify-content: space-between;
    font-size: 10px;
    color: var(--gpt-text-secondary, #8b7ba8);
    margin-top: 2px;
    gap: 4px;
    overflow: hidden;

    span {
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
  }
</style>
