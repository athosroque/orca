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

type ChatModelRecord = Pick<AgentSessionConversationView, 'options'>

/** A chat's model: its running child's `currentModelId` when known, else its saved `options.model`, else null. */
export function chatModelFrom(input: {
  liveModel?: string | null
  record?: ChatModelRecord | null
}): string | null {
  return (
    normalizeOptionalField(input.liveModel, AGENT_MODEL_MAX_LENGTH) ??
    normalizeOptionalField(input.record?.options?.model, AGENT_MODEL_MAX_LENGTH) ??
    null
  )
}

/** The installed chat host's live child current model; null without a ready child on this host. */
export async function readLiveChatModel(sessionId: string): Promise<string | null> {
  const host = getStructuredAgentSessionHost()
  if (typeof host?.reads?.liveModel !== 'function') {
    return null
  }
  try {
    return await host.reads.liveModel(sessionId)
  } catch {
    return null
  }
}

/** Resolve a chat's model by its session id or /clear root: live currentModelId, else saved running record, else null. */
export async function readChatModel(args: {
  store: AgentSessionRecordReader | null
  sessionId: string | null | undefined
  liveModel?: (sessionId: string) => Promise<string | null> | string | null
}): Promise<string | null> {
  const { store, sessionId } = args
  if (!sessionId) {
    return null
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
  let liveModel: string | null = null
  try {
    liveModel = (await (args.liveModel ?? readLiveChatModel)(liveSessionId)) ?? null
  } catch {
    liveModel = null
  }
  return chatModelFrom({ liveModel, record })
}

/** A terminal agent's hook-reported model; null when its status carries none. */
export function terminalAgentModel(paneKey: string): string | null {
  const status = agentHookServer.getPublicStatusSnapshotForPane(paneKey).find((row) => row.model)
  return normalizeOptionalField(status?.model, AGENT_MODEL_MAX_LENGTH) ?? null
}

/** Fill `model` on listed rows: chats from their live/saved model, terminal agents from hook status. */
export async function attachAgentConversationModels(
  rows: readonly AgentConversationRow[],
  store: AgentSessionRecordReader | null
): Promise<void> {
  await Promise.all(
    rows.map(async (row) => {
      row.model =
        row.kind === 'chat'
          ? await readChatModel({ store, sessionId: row.orcaSessionId })
          : terminalAgentModel(row.paneKey)
    })
  )
}

function readRecord(
  store: AgentSessionRecordReader | null,
  sessionId: string
): ChatModelRecord | null {
  try {
    return store?.getRecord(sessionId) ?? null
  } catch {
    return null
  }
}
