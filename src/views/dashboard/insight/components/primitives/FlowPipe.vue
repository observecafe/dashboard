<template>
  <div class="flow-pipe">
    <span class="flow-pipe__rate tabular" :style="{ color: labelColor }">{{ pipe.displayText }}</span>
    <svg class="flow-pipe__svg" viewBox="0 0 56 28" aria-hidden="true">
      <defs>
        <marker
          :id="`arr-${uid}`"
          viewBox="0 0 10 10"
          :refX="pipe.direction === 'forward' ? 8 : 2"
          refY="5"
          markerWidth="6"
          markerHeight="6"
          orient="auto"
        >
          <path :d="pipe.direction === 'forward' ? 'M0,1 L9,5 L0,9 Z' : 'M9,1 L0,5 L9,9 Z'" :fill="strokeColor" />
        </marker>
      </defs>
      <line
        :x1="pipe.direction === 'forward' ? 0 : 6"
        y1="14"
        :x2="pipe.direction === 'forward' ? 50 : 56"
        y2="14"
        :stroke="trackColor"
        stroke-width="8"
        stroke-linecap="round"
      />
      <line
        :x1="pipe.direction === 'forward' ? 0 : 8"
        y1="14"
        :x2="pipe.direction === 'forward' ? 48 : 56"
        y2="14"
        :stroke="strokeColor"
        stroke-width="3.5"
        :class="animClass"
        :style="{ '--pipe-dur': durationCss }"
        :marker-end="pipe.direction === 'forward' ? `url(#arr-${uid})` : undefined"
        :marker-start="pipe.direction === 'reverse' ? `url(#arr-${uid})` : undefined"
      />
    </svg>
    <span class="flow-pipe__sub">{{ subLabel }}</span>
  </div>
</template>

<script setup lang="ts">
  import { computed } from 'vue'
  import type { PipeState } from '../../types'

  const props = defineProps<{
    pipe: PipeState
    subLabel: string
  }>()

  const uid = `${props.pipe.id}-${Math.random().toString(36).slice(2, 7)}`

  const isActive = computed(() => props.pipe.rate !== null && props.pipe.rate > 0.01)

  const strokeColor = computed(() => {
    if (props.pipe.level >= 5) return '#ea325f'
    if (props.pipe.level >= 3) return '#f08c2e'
    if (!isActive.value) return '#c9c2d8'
    return props.pipe.channel === 'read' ? '#00bbb2' : '#702fed'
  })

  const trackColor = computed(() => {
    if (props.pipe.level >= 5) return '#ffe3ea'
    if (props.pipe.level >= 3) return '#fdf0d5'
    return props.pipe.channel === 'read' ? '#e1f7f6' : '#ede7f8'
  })

  const labelColor = computed(() => {
    if (props.pipe.level >= 5) return '#c81e45'
    if (props.pipe.level >= 3) return '#b85000'
    if (!isActive.value) return '#8b7ba8'
    return props.pipe.channel === 'read' ? '#008f88' : '#702fed'
  })

  const animClass = computed(() => {
    if (!isActive.value) return 'pipe-idle'
    return props.pipe.direction === 'forward' ? 'pipe-anim-fwd' : 'pipe-anim-rev'
  })

  const durationCss = computed(() => {
    const r = props.pipe.rate ?? 0
    const sec = Math.max(0.45, 2.2 - Math.log10(r + 1) * 0.34)
    return `${sec.toFixed(2)}s`
  })
</script>

<style scoped lang="less">
  .flow-pipe {
    display: flex;
    flex-direction: column;
    align-items: center;
    width: 100%;
  }

  .flow-pipe__rate {
    font-size: var(--ins-pipe-rate-fs, 11px);
    font-weight: 700;
    line-height: 1.2;
    margin-bottom: 3px;
    white-space: nowrap;
  }

  .flow-pipe__svg {
    width: 100%;
    height: 26px;
    overflow: visible;
  }

  .flow-pipe__sub {
    font-size: var(--ins-pipe-sub-fs, 9.5px);
    color: var(--gpt-text-secondary, #8b7ba8);
    margin-top: 2px;
    white-space: nowrap;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .tabular {
    font-variant-numeric: tabular-nums;
  }

  @keyframes insight-flow-fwd {
    from {
      stroke-dashoffset: 36;
    }
    to {
      stroke-dashoffset: 0;
    }
  }

  @keyframes insight-flow-rev {
    from {
      stroke-dashoffset: 0;
    }
    to {
      stroke-dashoffset: 36;
    }
  }

  .pipe-anim-fwd {
    stroke-dasharray: 9 9;
    animation: insight-flow-fwd var(--pipe-dur, 1.4s) linear infinite;
  }

  .pipe-anim-rev {
    stroke-dasharray: 9 9;
    animation: insight-flow-rev var(--pipe-dur, 1.6s) linear infinite;
  }

  .pipe-idle {
    stroke-dasharray: 4 6;
    opacity: 0.45;
  }
</style>
