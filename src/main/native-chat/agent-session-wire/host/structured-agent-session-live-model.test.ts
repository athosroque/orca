import { describe, expect, it, vi } from 'vitest'
import {
  readStructuredAgentSessionLiveModel,
  readStructuredAgentSessionLiveModelEffort
} from './structured-agent-session-live-model'

function fake<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test fake carries only the fields the code under test reads.
  return value as T
}

function context(
  child: { phase: 'ready' | 'starting'; fence: number } | null,
  readOptions?: (input: { sessionId: string; fence: number }) => Promise<{
    current: { model?: string; effort?: string }
  }>
) {
  return fake<Parameters<typeof readStructuredAgentSessionLiveModel>[0]>({
    sessions: new Map([['s1', { child }]]),
    deps: { adapter: { readOptions } }
  })
}

describe('structured chat live model', () => {
  it("reads a ready child's currentModelId from its adapter without starting one", async () => {
    const readOptions = vi.fn(async () => ({
      current: { model: 'opencode-go/deepseek-v4.1-flash', effort: 'high' }
    }))
    await expect(
      readStructuredAgentSessionLiveModel(context({ phase: 'ready', fence: 4 }, readOptions), 's1')
    ).resolves.toBe('opencode-go/deepseek-v4.1-flash')
    expect(readOptions).toHaveBeenCalledWith({ sessionId: 's1', fence: 4 })
  })

  it('returns null while the child is starting or no child is loaded', async () => {
    const readOptions = vi.fn(async () => ({ current: { model: 'live-model', effort: 'max' } }))
    await expect(
      readStructuredAgentSessionLiveModel(
        context({ phase: 'starting', fence: 4 }, readOptions),
        's1'
      )
    ).resolves.toBeNull()
    await expect(
      readStructuredAgentSessionLiveModel(context(null, readOptions), 's1')
    ).resolves.toBeNull()
    expect(readOptions).not.toHaveBeenCalled()
  })

  it('returns null when the adapter has no options reader or it fails', async () => {
    await expect(
      readStructuredAgentSessionLiveModel(context({ phase: 'ready', fence: 1 }), 's1')
    ).resolves.toBeNull()
    const readOptions = vi.fn(async () => {
      throw new Error('child closed')
    })
    await expect(
      readStructuredAgentSessionLiveModel(context({ phase: 'ready', fence: 1 }, readOptions), 's1')
    ).resolves.toBeNull()
  })
})

describe('structured chat live model and effort', () => {
  it("reads a ready child's current effort and model from one adapter call", async () => {
    const readOptions = vi.fn(async () => ({
      current: { model: 'opencode-go/deepseek-v4.1-flash', effort: 'high' }
    }))
    await expect(
      readStructuredAgentSessionLiveModelEffort(
        context({ phase: 'ready', fence: 4 }, readOptions),
        's1'
      )
    ).resolves.toEqual({ model: 'opencode-go/deepseek-v4.1-flash', effort: 'high' })
    expect(readOptions).toHaveBeenCalledTimes(1)
    expect(readOptions).toHaveBeenCalledWith({ sessionId: 's1', fence: 4 })
  })

  it('returns null effort when the adapter reports no effort, keeping the model', async () => {
    const readOptions = vi.fn(async () => ({
      current: { model: 'opencode/beam-free' }
    }))
    await expect(
      readStructuredAgentSessionLiveModelEffort(
        context({ phase: 'ready', fence: 2 }, readOptions),
        's1'
      )
    ).resolves.toEqual({ model: 'opencode/beam-free', effort: null })
  })

  it('returns null model and effort while starting, without a child, without a reader, or on failure', async () => {
    const readOptions = vi.fn(async () => ({
      current: { model: 'live-model', effort: 'max' }
    }))
    for (const session of [
      context({ phase: 'starting', fence: 4 }, readOptions),
      context(null, readOptions)
    ]) {
      await expect(readStructuredAgentSessionLiveModelEffort(session, 's1')).resolves.toEqual({
        model: null,
        effort: null
      })
    }
    expect(readOptions).not.toHaveBeenCalled()
    await expect(
      readStructuredAgentSessionLiveModelEffort(context({ phase: 'ready', fence: 1 }), 's1')
    ).resolves.toEqual({ model: null, effort: null })
    const failing = vi.fn(async () => {
      throw new Error('child closed')
    })
    await expect(
      readStructuredAgentSessionLiveModelEffort(
        context({ phase: 'ready', fence: 1 }, failing),
        's1'
      )
    ).resolves.toEqual({ model: null, effort: null })
  })
})
