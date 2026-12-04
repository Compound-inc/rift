import { Cause, Exit, Layer, ManagedRuntime, Option } from 'effect'
import type { Effect } from 'effect'
import {
  ServerObservabilityLayer,
  withServerRuntimeObservability,
} from './server-observability.layer'

/**
 * Reuse one memo map across all runtimes so shared layers such as database
 * clients are initialized once per process instead of once per domain runtime.
 */
const sharedRuntimeMemoMap = Layer.makeMemoMapUnsafe()

/**
 * Shared helper for running Effect programs from framework edges.
 *
 * The runner provides a single `ManagedRuntime` for a layer and standardizes
 * failure unwrapping so callers receive the first tagged error whenever possible.
 */
export function makeRuntimeRunner<TServices, TLayerError>(
  layer: Layer.Layer<TServices, TLayerError, never>,
) {
  const runtime = ManagedRuntime.make(
    Layer.mergeAll(layer, ServerObservabilityLayer),
    { memoMap: sharedRuntimeMemoMap },
  )

  /**
   * Layers are built lazily by the first run in each isolate. On Workers a
   * request that only joined someone else's in-flight build would be resumed
   * from that request's task, inheriting its I/O context and Postgres pool.
   * Awaiting the build as a plain promise first makes every caller continue
   * in its own context, and the run itself then starts synchronously from the
   * cached services.
   */
  const runExit = async <TValue, TError>(
    effect: Effect.Effect<TValue, TError, TServices>,
  ) => {
    await runtime.services()
    return (await runtime.runPromiseExit(
      withServerRuntimeObservability(effect),
    )) as Exit.Exit<TValue, TError>
  }

  const run = <TValue, TError>(
    effect: Effect.Effect<TValue, TError, TServices>,
  ) =>
    runExit(effect).then((exit) => {
      if (Exit.isSuccess(exit)) {
        return exit.value
      }

      const failure = Cause.findErrorOption(exit.cause)
      if (Option.isSome(failure)) {
        throw failure.value
      }

      throw Cause.squash(exit.cause)
    })

  return {
    runtime,
    run,
    runExit,
    dispose: () => runtime.dispose(),
  }
}
