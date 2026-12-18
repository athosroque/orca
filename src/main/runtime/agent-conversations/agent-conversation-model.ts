import type { AgentConversationRow } from '../../../shared/agent-conversations/agent-conversation-contracts'
import type { AgentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  AGENT_MODEL_MAX_LENGTH,
  normalizeOptionalField
} from '../../../shared/agent-status/contracts/agent-status-field-normalization'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  resolveLineageRunningSession,
  type AgentSessionRecordReader
} from '../orchestration/addressing/session-lineage/structured-session-lineage'

type ChatOptionsRecord = Pick<AgentSessionConversationView, 'options'>

export type LiveChatModelAndEffort = {
  model: string | null
  effort: string | null
}

/** A chat's model: its running child's `currentModelId` when known, else its saved `options.model`, else null. */
export function chatModelFrom(input: {
  liveModel?: string | null
  record?: ChatOptionsRecord | null
}): string | null {
  return (
    normalizeOptionalField(input.liveModel, AGENT_MODEL_MAX_LENGTH) ??
    normalizeOptionalField(input.record?.options?.model, AGENT_MODEL_MAX_LENGTH) ??
    null
  )
}

/** A chat's effort: its running child's reported effort when known, else its saved `options.effort`, else null. */
export function chatEffortFrom(input: {
  liveEffort?: string | null
  record?: ChatOptionsRecord | null
}): string | null {
  return (
    normalizeOptionalField(input.liveEffort, AGENT_MODEL_MAX_LENGTH) ??
    normalizeOptionalField(input.record?.options?.effort, AGENT_MODEL_MAX_LENGTH) ??
    null
  )
}

/** The installed chat host's live child current model and effort; nulls without a ready child on this host. */
export async function readLiveChatModelAndEffort(
  sessionId: string
): Promise<LiveChatModelAndEffort> {
  const host = getStructuredAgentSessionHost()
  const reads = host?.reads
  if (typeof reads?.liveModelAndEffort === 'function') {
    try {
      const live = await reads.liveModelAndEffort(sessionId)
      return { model: live?.model ?? null, effort: live?.effort ?? null }
    } catch {
      return { model: null, effort: null }
    }
  }
  if (typeof reads?.liveModel !== 'function') {
    return { model: null, effort: null }
  }
  try {
    return { model: await reads.liveModel(sessionId), effort: null }
  } catch {
    return { model: null, effort: null }
  }
}

/** The installed chat host's live child current model; null without a ready child on this host. */
export async function readLiveChatModel(sessionId: string): Promise<string | null> {
  return (await readLiveChatModelAndEffort(sessionId)).model
}

/** Resolve a chat's model and effort by its session id or /clear root: live child, else saved running record, else null. */
export async function readChatModelAndEffort(args: {
  store: AgentSessionRecordReader | null
  sessionId: string | null | undefined
  liveModel?: (sessionId: string) => Promise<string | null> | string | null
}): Promise<LiveChatModelAndEffort> {
  const { store, sessionId } = args
  if (!sessionId) {
    return { model: null, effort: null }
  }
  let running: ReturnType<typeof resolveLineageRunningSession> | null = null
  try {
    running = store ? resolveLineageRunningSession(store, sessionId) : null
  } catch {
    running = null
  }
  const record =
    running && running.kind !== 'unverifiable' ? running.record : readRecord(store, sessionId)
  const liveSessionId = running && running.kind !== 'unverifiable' ? running.sessionId : sessionId
  let live: LiveChatModelAndEffort = { model: null, effort: null }
  try {
    live = args.liveModel
      ? { model: (await args.liveModel(liveSessionId)) ?? null, effort: null }
      : await readLiveChatModelAndEffort(liveSessionId)
  } catch {
    live = { model: null, effort: null }
  }
  return {
    model: chatModelFrom({ liveModel: live.model, record }),
    effort: chatEffortFrom({ liveEffort: live.effort, record })
  }
}

/** Resolve a chat's model by its session id or /clear root: live currentModelId, else saved running record, else null. */
export async function readChatModel(args: {
  store: AgentSessionRecordReader | null
  sessionId: string | null | undefined
  liveModel?: (sessionId: string) => Promise<string | null> | string | null
}): Promise<string | null> {
  return (await readChatModelAndEffort(args)).model
}

/** A terminal agent's hook-reported model; null when its status carries none. */
export function terminalAgentModel(paneKey: string): string | null {
  const status = agentHookServer.getPublicStatusSnapshotForPane(paneKey).find((row) => row.model)
  return normalizeOptionalField(status?.model, AGENT_MODEL_MAX_LENGTH) ?? null
}

/** Fill `model` and `effort` on listed rows: chats from their live/saved options, terminal agents from hook status. */
export async function attachAgentConversationModels(
  rows: readonly AgentConversationRow[],
  store: AgentSessionRecordReader | null
): Promise<void> {
  await Promise.all(
    rows.map(async (row) => {
      if (row.kind === 'chat') {
        const { model, effort } = await readChatModelAndEffort({
          store,
          sessionId: row.orcaSessionId
        })
        row.model = model
        row.effort = effort
        return
      }
      row.model = terminalAgentModel(row.paneKey)
      row.effort = null
    })
  )
}

function readRecord(
  store: AgentSessionRecordReader | null,
  sessionId: string
): ChatOptionsRecord | null {
  try {
    return store?.getRecord(sessionId) ?? null
  } catch {
    return null
  }
}
