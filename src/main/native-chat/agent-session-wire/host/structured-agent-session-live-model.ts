import type { StructuredAgentSessionAdapter } from '../providers/structured-agent-session-adapter'
import type { StructuredAgentSessionHostSession } from './structured-agent-session-host-types'

type LiveModelContext = {
  sessions: Pick<Map<string, StructuredAgentSessionHostSession>, 'get'>
  deps: { adapter: Pick<StructuredAgentSessionAdapter, 'readOptions'> }
}

export type StructuredAgentSessionLiveModelEffort = {
  model: string | null
  effort: string | null
}

/** A running child's current model and effort from one adapter read (never starts one); nulls without a ready child. */
export async function readStructuredAgentSessionLiveModelEffort(
  context: LiveModelContext,
  sessionId: string
): Promise<StructuredAgentSessionLiveModelEffort> {
  const child = context.sessions.get(sessionId)?.child
  if (!child || child.phase === 'starting') {
    return { model: null, effort: null }
  }
  const readOptions = context.deps.adapter?.readOptions
  if (!readOptions) {
    return { model: null, effort: null }
  }
  const options = await readOptions({ sessionId, fence: child.fence }).catch(() => undefined)
  return {
    model: options?.current.model ?? null,
    effort: options?.current.effort ?? null
  }
}

/** A running child's current model (`currentModelId`) from its adapter (never starts one); null without a ready child. */
export async function readStructuredAgentSessionLiveModel(
  context: LiveModelContext,
  sessionId: string
): Promise<string | null> {
  return (await readStructuredAgentSessionLiveModelEffort(context, sessionId)).model
}
