<template>
  <div class="wm-ring">
    <svg class="wm-ring__svg" viewBox="0 0 40 40" aria-hidden="true">
      <circle cx="20" cy="20" r="16" fill="none" stroke="#eeecf0" stroke-width="4.5" />
      <circle
        cx="20"
        cy="20"
        r="16"
        fill="none"
        :stroke="styleObj.bar"
        stroke-width="4.5"
        stroke-linecap="round"
        :stroke-dasharray="CIRCUMFERENCE"
        :stroke-dashoffset="dashOffset"
        class="wm-ring__arc"
      />
    </svg>
    <div class="wm-ring__info">
      <div class="wm-ring__label">{{ label }}</div>
      <div class="wm-ring__value tabular" :style="{ color: styleObj.text }">
        {{ percent !== null ? `${percent.toFixed(1)}%` : '—' }}
      </div>
      <div v-if="sub" class="wm-ring__sub tabular">{{ sub }}</div>
    </div>
  </div>
</template>

<script setup lang="ts">
  import { computed } from 'vue'
  import type { WatermarkLevel } from '../../types'
  import { WATERMARK_STYLES } from '../../spec/watermarks'

  const CIRCUMFERENCE = 100.53

  const props = defineProps<{
    label: string
    percent: number | null
    level: WatermarkLevel
    sub?: string
  }>()

  const styleObj = computed(() => WATERMARK_STYLES[props.level])

  const dashOffset = computed(() => {
    const p = props.percent === null ? 0 : Math.max(0, Math.min(100, props.percent))
    return (CIRCUMFERENCE * (1 - p / 100)).toFixed(1)
  })
</script>

<style scoped lang="less">
  .wm-ring {
    display: inline-flex;
    align-items: center;
    gap: 8px;
  }

  .wm-ring__svg {
    width: 36px;
    height: 36px;
    transform: rotate(-90deg);
    flex-shrink: 0;
  }

  .wm-ring__arc {
    transition: stroke-dashoffset 0.3s ease, stroke 0.25s ease;
  }

  .wm-ring__label {
    font-size: 10px;
    color: var(--gpt-text-secondary, #8b7ba8);
    line-height: 1.2;
  }

  .wm-ring__value {
    font-size: 13px;
    font-weight: 700;
    line-height: 1.2;
  }

  .wm-ring__sub {
    font-size: 10px;
    color: var(--gpt-text-secondary, #8b7ba8);
    line-height: 1.2;
    white-space: nowrap;
  }

  .tabular {
    font-variant-numeric: tabular-nums;
  }
</style>
