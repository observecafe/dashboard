<template>
  <a-modal
    :visible="visible"
    :title="$t('insight.limits.title')"
    :width="440"
    popup-container=".insight-page"
    @ok="handleSave"
    @cancel="$emit('close')"
  >
    <p class="limits-desc">{{ $t('insight.limits.desc') }}</p>
    <a-form :model="form" layout="vertical" size="small">
      <a-form-item :label="$t('insight.limits.writeBuffer')">
        <a-input-number
          v-model="form.writeBufferMB"
          :min="0"
          :step="128"
          allow-clear
          :placeholder="detectedLimits?.writeBufferMB ? `Auto: ${detectedLimits.writeBufferMB}` : 'e.g. 1024'"
        />
      </a-form-item>
      <a-form-item :label="$t('insight.limits.queryMemory')">
        <a-input-number
          v-model="form.queryMemoryMB"
          :min="0"
          :step="256"
          allow-clear
          :placeholder="detectedLimits?.queryMemoryMB ? `Auto: ${detectedLimits.queryMemoryMB}` : 'e.g. 2048'"
        />
      </a-form-item>
      <a-form-item :label="$t('insight.limits.scanMemory')">
        <a-input-number
          v-model="form.scanMemoryMB"
          :min="0"
          :step="256"
          allow-clear
          :placeholder="detectedLimits?.scanMemoryMB ? `Auto: ${detectedLimits.scanMemoryMB}` : 'e.g. 2048'"
        />
      </a-form-item>
      <a-form-item :label="$t('insight.limits.writeCache')">
        <a-input-number
          v-model="form.writeCacheGB"
          :min="0"
          :step="10"
          allow-clear
          :placeholder="detectedLimits?.writeCacheGB ? `Auto: ${detectedLimits.writeCacheGB}` : 'e.g. 50'"
        />
      </a-form-item>
      <a-form-item :label="$t('insight.limits.storageQuota')" :extra="$t('insight.limits.storageQuotaHint')">
        <a-input-number v-model="form.storageQuotaGB" :min="0" :step="50" allow-clear placeholder="e.g. 500" />
      </a-form-item>
    </a-form>

    <div class="limits-probe-row">
      <a-button type="text" size="small" :loading="probing" @click="handleProbeConfig">
        {{ $t('insight.limits.probeConfig') }}
      </a-button>
    </div>
  </a-modal>
</template>

<script setup lang="ts">
  import { reactive, ref, watch } from 'vue'
  import { useI18n } from 'vue-i18n'
  import { Message } from '@arco-design/web-vue'
  import type { InsightLimits } from '../../types'
  import { probeRunningConfigLimits } from '../../providers/direct-metrics-provider'

  const props = defineProps<{
    visible: boolean
    limits: InsightLimits
    detectedLimits?: Partial<InsightLimits>
  }>()

  const emit = defineEmits<{
    (e: 'close'): void
    (e: 'save', next: InsightLimits): void
  }>()

  const { t } = useI18n()
  const probing = ref(false)

  const form = reactive<{
    writeBufferMB: number | undefined
    queryMemoryMB: number | undefined
    scanMemoryMB: number | undefined
    writeCacheGB: number | undefined
    storageQuotaGB: number | undefined
  }>({
    writeBufferMB: undefined,
    queryMemoryMB: undefined,
    scanMemoryMB: undefined,
    writeCacheGB: undefined,
    storageQuotaGB: undefined,
  })

  watch(
    () => props.visible,
    (open) => {
      if (!open) return
      form.writeBufferMB = props.limits.writeBufferMB ?? undefined
      form.queryMemoryMB = props.limits.queryMemoryMB ?? undefined
      form.scanMemoryMB = props.limits.scanMemoryMB ?? undefined
      form.writeCacheGB = props.limits.writeCacheGB ?? undefined
      form.storageQuotaGB = props.limits.storageQuotaGB ?? undefined
    }
  )

  async function handleProbeConfig() {
    probing.value = true
    try {
      const detected = await probeRunningConfigLimits()
      if (!detected) {
        Message.info(t('insight.limits.probeUnavailable'))
        return
      }
      if (detected.writeBufferMB) form.writeBufferMB = detected.writeBufferMB
      if (detected.queryMemoryMB) form.queryMemoryMB = detected.queryMemoryMB
      if (detected.scanMemoryMB) form.scanMemoryMB = detected.scanMemoryMB
      if (detected.writeCacheGB) form.writeCacheGB = detected.writeCacheGB
      Message.success(t('insight.limits.probeSuccess'))
    } finally {
      probing.value = false
    }
  }

  function handleSave() {
    emit('save', {
      writeBufferMB: form.writeBufferMB && form.writeBufferMB > 0 ? form.writeBufferMB : null,
      queryMemoryMB: form.queryMemoryMB && form.queryMemoryMB > 0 ? form.queryMemoryMB : null,
      scanMemoryMB: form.scanMemoryMB && form.scanMemoryMB > 0 ? form.scanMemoryMB : null,
      writeCacheGB: form.writeCacheGB && form.writeCacheGB > 0 ? form.writeCacheGB : null,
      storageQuotaGB: form.storageQuotaGB && form.storageQuotaGB > 0 ? form.storageQuotaGB : null,
    })
    Message.success(t('insight.limits.saved'))
    emit('close')
  }
</script>

<style scoped lang="less">
  .limits-desc {
    margin: 0 0 12px;
    font-size: 12px;
    color: var(--gpt-brand-700, #5a4a70);
    line-height: 1.5;
  }

  .limits-probe-row {
    margin-top: -4px;
  }
</style>
