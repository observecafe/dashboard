<template>
  <svg class="cyl-svg" :style="{ width: `${width}px`, height: `${height}px` }" viewBox="0 0 44 62" aria-hidden="true">
    <defs>
      <linearGradient :id="`cyl-grad-${uid}`" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" :stop-color="bodyStart" />
        <stop offset="50%" :stop-color="bodyMid" />
        <stop offset="100%" :stop-color="bodyEnd" />
      </linearGradient>
    </defs>
    <!-- Glass shell -->
    <path
      d="M5,10 L5,52 A17,6 0 0,0 39,52 L39,10"
      :fill="mode === 'purple' ? '#f7f3fc' : '#fafafa'"
      stroke="rgba(71, 52, 96, 0.22)"
      stroke-width="1.2"
    />
    <!-- Fill body -->
    <path
      v-if="clampedPct > 0"
      :d="`M6,${topY} L6,51.5 A16,5.5 0 0,0 38,51.5 L38,${topY} Z`"
      :fill="`url(#cyl-grad-${uid})`"
      opacity="0.88"
    />
    <!-- Fill surface meniscus -->
    <ellipse v-if="clampedPct > 0" cx="22" :cy="topY" rx="16" ry="4.8" :fill="topCapColor" />
    <!-- Top rim -->
    <ellipse
      cx="22"
      cy="10"
      rx="17"
      ry="5.5"
      fill="#ffffff"
      fill-opacity="0.7"
      stroke="rgba(71, 52, 96, 0.28)"
      stroke-width="1.2"
    />
  </svg>
</template>

<script setup lang="ts">
  import { computed } from 'vue'
  import type { WatermarkLevel } from '../../types'
  import { WATERMARK_STYLES } from '../../spec/watermarks'

  const props = withDefaults(
    defineProps<{
      percent: number | null
      mode?: 'purple' | 'watermark'
      level?: WatermarkLevel
      width?: number
      height?: number
    }>(),
    {
      mode: 'purple',
      level: 1,
      width: 38,
      height: 54,
    }
  )

  const uid = Math.random().toString(36).slice(2, 8)

  const clampedPct = computed(() => {
    if (props.percent === null || Number.isNaN(props.percent)) return 0
    return Math.max(4, Math.min(100, props.percent))
  })

  const topY = computed(() => (50 - (clampedPct.value / 100) * 37).toFixed(1))

  const bodyStart = computed(() => (props.mode === 'purple' ? '#5519c4' : WATERMARK_STYLES[props.level].bar))
  const bodyMid = computed(() => (props.mode === 'purple' ? '#8b5cf6' : WATERMARK_STYLES[props.level].bar))
  const bodyEnd = computed(() => (props.mode === 'purple' ? '#702fed' : WATERMARK_STYLES[props.level].text))
  const topCapColor = computed(() => (props.mode === 'purple' ? '#b492ff' : WATERMARK_STYLES[props.level].top))
</script>

<style scoped lang="less">
  .cyl-svg {
    flex-shrink: 0;
  }
</style>
