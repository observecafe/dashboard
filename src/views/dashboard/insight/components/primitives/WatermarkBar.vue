<template>
  <div class="wm-bar" :style="{ height: `${height}px` }">
    <div
      class="wm-bar__fill"
      :style="{
        width: `${clampedPct}%`,
        background: fillColor,
      }"
    />
  </div>
</template>

<script setup lang="ts">
  import { computed } from 'vue'
  import type { WatermarkLevel } from '../../types'
  import { WATERMARK_STYLES } from '../../spec/watermarks'

  const props = withDefaults(
    defineProps<{
      percent: number | null
      level: WatermarkLevel
      height?: number
      /** When true (unbounded metric without cap), renders calm brand purple fill */
      brandAccent?: boolean
    }>(),
    {
      height: 6,
      brandAccent: false,
    }
  )

  const clampedPct = computed(() => {
    if (props.percent === null || Number.isNaN(props.percent)) return props.brandAccent ? 35 : 0
    return Math.max(0, Math.min(100, props.percent))
  })

  const fillColor = computed(() => {
    if (props.brandAccent) return '#702fed'
    return WATERMARK_STYLES[props.level].bar
  })
</script>

<style scoped lang="less">
  .wm-bar {
    width: 100%;
    border-radius: 999px;
    background: #eeecf0;
    overflow: hidden;
  }

  .wm-bar__fill {
    height: 100%;
    border-radius: 999px;
    transition: width 0.3s ease, background-color 0.25s ease;
  }
</style>
