<template>
  <div
    :id="cardId"
    class="sub-card"
    :class="[
      level >= 3 ? `sub-card--level-${level}` : '',
      { 'sub-card--unsupported': unsupported, 'sub-card--flashing': flashing },
    ]"
    @click="$emit('select')"
  >
    <slot />
  </div>
</template>

<script setup lang="ts">
  import type { WatermarkLevel } from '../../types'

  withDefaults(
    defineProps<{
      cardId?: string
      level?: WatermarkLevel
      unsupported?: boolean
      flashing?: boolean
    }>(),
    {
      cardId: undefined,
      level: 0,
      unsupported: false,
      flashing: false,
    }
  )

  defineEmits<{
    (e: 'select'): void
  }>()
</script>

<style scoped lang="less">
  .sub-card {
    background: var(--gpt-bg-panel, #ffffff);
    border: 1px solid rgba(71, 52, 96, 0.11);
    border-radius: var(--ins-card-radius, 6px);
    padding: var(--ins-card-pad, 8px);
    box-shadow: 0 1px 2px rgba(71, 52, 96, 0.03);
    cursor: pointer;
    transition: border-color 0.18s ease, box-shadow 0.18s ease, background-color 0.18s ease;

    &:hover {
      border-color: var(--gpt-main-purple, #702fed);
      box-shadow: 0 0 0 2px rgba(112, 47, 237, 0.1), 0 3px 10px rgba(71, 52, 96, 0.07);
    }

    &--unsupported {
      opacity: 0.55;
      border-style: dashed;
    }

    &--level-3 {
      border-color: rgba(220, 174, 40, 0.65);
      background: #fffdf5;
      box-shadow: inset 3px 0 0 #dcae28, 0 1px 4px rgba(220, 174, 40, 0.1);
    }

    &--level-4 {
      border-color: rgba(240, 140, 46, 0.72);
      background: #fff8f0;
      box-shadow: inset 3px 0 0 #f08c2e, 0 2px 8px rgba(240, 140, 46, 0.14);
    }

    &--level-5 {
      border-color: rgba(234, 50, 95, 0.78);
      background: #fff4f7;
      box-shadow: inset 3px 0 0 #ea325f, 0 2px 10px rgba(234, 50, 95, 0.18);
      animation: insight-card-pulse-red 2s ease-in-out infinite;
    }

    &--flashing {
      outline: 2px solid var(--gpt-main-purple, #702fed);
      outline-offset: 2px;
    }
  }

  @keyframes insight-card-pulse-red {
    0%,
    100% {
      box-shadow: inset 3px 0 0 #ea325f, 0 0 0 0 rgba(234, 50, 95, 0.18);
    }
    50% {
      box-shadow: inset 3px 0 0 #ea325f, 0 0 0 3px rgba(234, 50, 95, 0.16);
    }
  }
</style>
