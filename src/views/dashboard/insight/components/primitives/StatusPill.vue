<template>
  <button
    :id="`card-${item.id}`"
    type="button"
    class="status-pill tabular"
    :class="{ 'is-flashing': flashing }"
    :style="{
      background: styleObj.bg,
      borderColor: styleObj.border,
    }"
    @click="$emit('select', item.id)"
  >
    <span class="status-pill__dot" :class="{ 'is-active': item.active }" :style="{ background: styleObj.bar }" />
    <span class="status-pill__name">{{ item.name }}</span>
    <span v-if="item.inflight !== null" class="status-pill__count">{{ item.inflight }}</span>
    <span class="status-pill__sub" :style="{ color: styleObj.text }">{{ item.subLabel }}</span>
  </button>
</template>

<script setup lang="ts">
  import { computed } from 'vue'
  import type { BgTaskItem } from '../../types'
  import { WATERMARK_STYLES } from '../../spec/watermarks'

  const props = defineProps<{
    item: BgTaskItem
    flashing?: boolean
  }>()

  defineEmits<{
    (e: 'select', id: string): void
  }>()

  const styleObj = computed(() => WATERMARK_STYLES[props.item.level])
</script>

<style scoped lang="less">
  .status-pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 4px 10px;
    border-radius: 999px;
    border: 1px solid transparent;
    font-size: var(--ins-body-fs, 11px);
    cursor: pointer;
    transition: box-shadow 0.15s ease, transform 0.12s ease;

    &:hover {
      box-shadow: 0 2px 6px rgba(71, 52, 96, 0.12);
      transform: translateY(-0.5px);
    }

    &.is-flashing {
      animation: insight-pill-flash 0.55s ease-in-out 3;
      box-shadow: 0 0 0 3px rgba(112, 47, 237, 0.35);
    }
  }

  .status-pill__dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    flex-shrink: 0;

    &.is-active {
      animation: insight-pill-breathe 1.8s ease-in-out infinite;
    }
  }

  .status-pill__name {
    font-weight: 700;
    color: var(--gpt-main-dark, #473460);
  }

  .status-pill__count {
    padding: 0 5px;
    border-radius: 4px;
    background: rgba(255, 255, 255, 0.85);
    color: var(--gpt-main-dark, #473460);
    font-weight: 600;
  }

  .status-pill__sub {
    font-weight: 600;
  }

  .tabular {
    font-variant-numeric: tabular-nums;
  }

  @keyframes insight-pill-breathe {
    0%,
    100% {
      opacity: 1;
      transform: scale(1);
    }
    50% {
      opacity: 0.45;
      transform: scale(0.86);
    }
  }
  @keyframes insight-pill-flash {
    0%,
    100% {
      box-shadow: 0 0 0 3px rgba(112, 47, 237, 0.45);
    }
    50% {
      box-shadow: 0 0 0 6px rgba(234, 50, 95, 0.35);
    }
  }
</style>
