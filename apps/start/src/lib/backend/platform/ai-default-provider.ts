import { wrapLanguageModel } from 'ai'
import { createWorkersAI } from 'workers-ai-provider'
import type { PlatformBindings } from './bindings'

/**
 * Opt-in override that sends every string-id model call to one Workers AI
 * model, for staging and preview deployments that have no third-party AI keys.
 *
 * Rift passes catalog ids such as `alibaba/qwen3.8-omni-flash` to the AI SDK
 * as plain strings, which resolve through `globalThis.AI_SDK_DEFAULT_PROVIDER`
 * (the Vercel AI Gateway when unset). Pointing that global at Workers AI covers
 * chat, title generation and compaction without touching their code. Catalog
 * ids still drive policy, quotas and pricing; only the runtime model changes.
 * BYOK and OpenRouter routes construct their own provider and are unaffected.
 *
 * Enabled with `AI_DEFAULT_PROVIDER_OVERRIDE=workers-ai:<model>`, e.g.
 * `workers-ai:@cf/openai/gpt-oss-120b`. Llama models on Workers AI stream every
 * token in both the native and OpenAI formats, which this provider emits
 * twice, so pick a model that streams one format only. Never set it in
 * production: every model a user picks would silently become that model.
 */
const PREFIX = 'workers-ai:'
/**
 * Reasoning models spend output tokens thinking before they answer. Calls
 * with tiny budgets (title generation asks for 50) would end mid-thought with
 * no text, so give them headroom.
 */
const MIN_OUTPUT_TOKENS = 1024

let installedFor: string | undefined

export function installAiDefaultProviderOverride(
  bindings: PlatformBindings | undefined,
): void {
  const spec = process.env.AI_DEFAULT_PROVIDER_OVERRIDE?.trim()
  if (!spec?.startsWith(PREFIX) || !bindings?.AI) return
  // The AI binding is the same object for the life of the isolate.
  if (installedFor === spec) return

  const modelId = spec.slice(PREFIX.length)
  const workersAi = createWorkersAI({ binding: bindings.AI as never })
  const provider = {
    specificationVersion: 'v4' as const,
    languageModel: () =>
      wrapLanguageModel({
        model: workersAi(modelId as never),
        middleware: {
          specificationVersion: 'v4',
          transformParams: async ({ params }) => ({
            ...params,
            maxOutputTokens:
              params.maxOutputTokens === undefined
                ? undefined
                : Math.max(params.maxOutputTokens, MIN_OUTPUT_TOKENS),
          }),
        },
      }),
    embeddingModel: (id: string) => {
      throw new Error(`Embeddings are not available with ${spec} (requested ${id})`)
    },
    imageModel: (id: string) => {
      throw new Error(`Image models are not available with ${spec} (requested ${id})`)
    },
  }
  globalThis.AI_SDK_DEFAULT_PROVIDER = provider as never
  installedFor = spec
  console.warn(`AI_DEFAULT_PROVIDER_OVERRIDE active: all string model ids use ${modelId}`)
}
