import type { StructuredAgentSessionAdapter } from '../providers/structured-agent-session-adapter'
import type { StructuredAgentSessionHostSession } from './structured-agent-session-host-types'

type LiveModelContext = {
  sessions: Pick<Map<string, StructuredAgentSessionHostSession>, 'get'>
  deps: { adapter: Pick<StructuredAgentSessionAdapter, 'readOptions'> }
}

/** A running child's current model (`currentModelId`) from its adapter (never starts one); null without a ready child. */
export async function readStructuredAgentSessionLiveModel(
  context: LiveModelContext,
  sessionId: string
): Promise<string | null> {
  const child = context.sessions.get(sessionId)?.child
  if (!child || child.phase === 'starting') {
    return null
  }
  const readOptions = context.deps.adapter?.readOptions
  if (!readOptions) {
    return null
  }
  const options = await readOptions({ sessionId, fence: child.fence }).catch(() => undefined)
  return options?.current.model ?? null
}
