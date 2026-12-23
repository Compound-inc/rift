import { Effect, Layer, ServiceMap } from 'effect'
import { FileConversionError } from '../domain/errors'
import { getServerInstanceCapabilities } from '@/lib/backend/self-host/instance-settings.service'
import { getPlatformBindings } from '@/lib/backend/platform/request-scope'
import { convertWithWorkersAi } from './workers-ai-markdown'

const DEFAULT_WORKER_TIMEOUT_MS = 20_000

type MarkdownWorkerResponse = {
  readonly markdown?: unknown
  readonly error?: unknown
  readonly tokens?: unknown
}

type WorkerRequestHandle = {
  readonly controller: AbortController
  readonly timeoutId: ReturnType<typeof setTimeout>
}

export type MarkdownConversionServiceShape = {
  readonly convertFromUrl: (input: {
    readonly fileUrl: string
    readonly fileName: string
    readonly requestId: string
  }) => Effect.Effect<
    {
      readonly markdown: string
      readonly tokenCount: number
    },
    FileConversionError
  >
}

/**
 * Shared markdown conversion adapter
 */
export class MarkdownConversionService extends ServiceMap.Service<
  MarkdownConversionService,
  MarkdownConversionServiceShape
>()('file-backend/MarkdownConversionService') {
  static readonly layer = Layer.succeed(this, {
    convertFromUrl: Effect.fn('MarkdownConversionService.convertFromUrl')(
      ({ fileUrl, fileName, requestId }) =>
        Effect.gen(function* () {
          const bindings = getPlatformBindings()
          if (bindings?.AI) {
            const ai = bindings.AI
            const result = yield* Effect.tryPromise({
              try: (signal) =>
                convertWithWorkersAi({
                  ai,
                  uploads: bindings.UPLOADS,
                  fileUrl,
                  fileName,
                  signal,
                }),
              catch: (error) =>
                new FileConversionError({
                  message: 'Failed to convert uploaded file',
                  requestId,
                  statusCode: 502,
                  cause: String(error),
                }),
            }).pipe(
              Effect.timeoutOrElse({
                duration: readTimeoutMs(),
                onTimeout: () =>
                  Effect.fail(
                    new FileConversionError({
                      message: 'Markdown conversion timed out',
                      requestId,
                      statusCode: 504,
                    }),
                  ),
              }),
            )
            if (!result.ok) {
              return yield* Effect.fail(
                new FileConversionError({
                  message: result.error,
                  requestId,
                  statusCode: result.status,
                }),
              )
            }
            if (!result.markdown) {
              return yield* Effect.fail(
                new FileConversionError({
                  message: 'Conversion response did not include markdown',
                  requestId,
                  statusCode: 502,
                }),
              )
            }
            yield* Effect.logInfo('markdown_conversion_succeeded', {
              requestId,
              fileName,
              tokenCount: result.tokens,
              markdownChars: result.markdown.length,
              via: 'workers_ai_binding',
            })
            return { markdown: result.markdown, tokenCount: result.tokens }
          }

          const capabilities = getServerInstanceCapabilities()
          const workerUrl = readRequiredEnv('CF_MARKDOWN_WORKER_URL')
          const workerToken = readRequiredEnv('CF_MARKDOWN_WORKER_TOKEN')
          if (
            !capabilities.markdownWorkerAvailable ||
            !workerUrl ||
            !workerToken
          ) {
            return yield* Effect.fail(
              new FileConversionError({
                message:
                  'Markdown conversion is disabled because CF_MARKDOWN_WORKER_URL or CF_MARKDOWN_WORKER_TOKEN is missing.',
                requestId,
                statusCode: 503,
              }),
            )
          }

          const effectiveTimeoutMs = readTimeoutMs()
          const { response, workerPayload } = yield* Effect.acquireRelease(
            Effect.sync(() => {
              const controller = new AbortController()
              const timeoutId = setTimeout(
                () => controller.abort(),
                effectiveTimeoutMs,
              )

              return {
                controller,
                timeoutId,
              } satisfies WorkerRequestHandle
            }),
            ({ controller, timeoutId }) =>
              Effect.sync(() => {
                clearTimeout(timeoutId)
                if (!controller.signal.aborted) {
                  controller.abort()
                }
              }),
          ).pipe(
            Effect.flatMap(({ controller }) =>
              Effect.gen(function* () {
                const response = yield* Effect.tryPromise({
                  try: () =>
                    fetch(resolveWorkerConvertUrl(workerUrl), {
                      method: 'POST',
                      headers: {
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${workerToken}`,
                      },
                      body: JSON.stringify({
                        fileUrl,
                        fileName,
                      }),
                      signal: controller.signal,
                    }),
                  catch: (error) => {
                    if (error instanceof Error && error.name === 'AbortError') {
                      return new FileConversionError({
                        message: 'Markdown conversion timed out',
                        requestId,
                        statusCode: 504,
                      })
                    }
                    return new FileConversionError({
                      message: 'Failed to convert uploaded file',
                      requestId,
                      statusCode: 502,
                      cause: String(error),
                    })
                  },
                })

                const workerPayload = yield* Effect.tryPromise({
                  try: async () => {
                    try {
                      return (await response.json()) as MarkdownWorkerResponse
                    } catch {
                      return null
                    }
                  },
                  catch: (error) =>
                    new FileConversionError({
                      message: 'Failed to read markdown conversion response',
                      requestId,
                      statusCode: 502,
                      cause: String(error),
                    }),
                })

                return { response, workerPayload }
              }),
            ),
            Effect.scoped,
          )

          if (!response.ok) {
            const message =
              workerPayload && typeof workerPayload.error === 'string'
                ? workerPayload.error
                : 'Failed to convert uploaded file'
            return yield* Effect.fail(
              new FileConversionError({
                message,
                requestId,
                statusCode: response.status,
              }),
            )
          }

          const markdown =
            workerPayload && typeof workerPayload.markdown === 'string'
              ? workerPayload.markdown
              : ''
          if (!markdown) {
            return yield* Effect.fail(
              new FileConversionError({
                message: 'Conversion response did not include markdown',
                requestId,
                statusCode: 502,
              }),
            )
          }

          const tokenCount =
            workerPayload && typeof workerPayload.tokens === 'number'
              ? workerPayload.tokens
              : 0

          // Metadata-only log so we can diagnose conversion latency
          // and token volume without dumping the full markdown
          // (which can be tens of KB and may contain user PII).
          // Use Effect.logDebug + `EFFECT_MIN_LOG_LEVEL=Debug` if you
          // need the full markdown body locally; never log it in prod.
          yield* Effect.logInfo('markdown_conversion_succeeded', {
            requestId,
            fileName,
            tokenCount,
            markdownChars: markdown.length,
          })

          return {
            markdown,
            tokenCount,
          }
        }),
    ),
  })
}

function readTimeoutMs(): number {
  const timeoutMs = Number.parseInt(
    process.env.CF_MARKDOWN_WORKER_TIMEOUT_MS ?? '',
    10,
  )
  return Number.isFinite(timeoutMs)
    ? Math.max(1_000, timeoutMs)
    : DEFAULT_WORKER_TIMEOUT_MS
}

function readRequiredEnv(name: string): string | null {
  const raw = process.env[name]
  if (!raw) return null
  const trimmed = raw.trim()
  return trimmed.length > 0 ? trimmed : null
}

function resolveWorkerConvertUrl(workerUrl: string): string {
  const normalized = workerUrl.trim()
  if (normalized.endsWith('/convert')) return normalized
  return `${normalized.replace(/\/$/, '')}/convert`
}
