import type { Model, ServiceConfig } from '@/types'

// hiddenModels 返回 HIDE_MODELS 中的模型 ID，与服务端一致去掉 models/ 前缀
export function hiddenModels(value: string | undefined | null): Set<string> {
  return new Set(
    (value ?? '')
      .split(',')
      .map((id) => id.trim().replace(/^models\//, ''))
      .filter(Boolean),
  )
}

// buildChatModel 判断模型是否为经 Build 写代码助手回答的 -build 或 -build-agent 模型
export function buildChatModel(model: Pick<Model, 'id'>): boolean {
  return model.id.endsWith('-build') || model.id.endsWith('-build-agent')
}

// apiVisible 判断模型是否在公开 API 中提供：没有在模型目录中隐藏，-build / -build-agent 模型仅在 Build Safe Mode 启用时可见
export function apiVisible(
  model: Pick<Model, 'id'>,
  config: ServiceConfig | null,
  buildSafeEnabled = false,
): boolean {
  if (buildChatModel(model) && !buildSafeEnabled) return false
  if (config === null) return true
  return !hiddenModels(config.hide_models).has(model.id)
}
