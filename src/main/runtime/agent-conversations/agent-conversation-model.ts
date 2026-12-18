import { homedir } from 'node:os'
import type {
  AgentConversationEffortSource,
  AgentConversationRow
} from '../../../shared/agent-conversations/agent-conversation-contracts'
import type { AgentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { isNativeLocalLocation } from '../../../shared/execution-host/execution-host'
import {
  AGENT_MODEL_MAX_LENGTH,
  normalizeOptionalField
} from '../../../shared/agent-status/contracts/agent-status-field-normalization'
import { readOpenCodeConfigDefaultEfforts } from '../../opencode/model-launch/opencode-config-model-efforts'
import { OPENCODE_DEFAULT_VARIANT } from '../../opencode/model-launch/opencode-model-catalog-listing'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  resolveLineageRunningSession,
  type AgentSessionRecordReader
} from '../orchestration/addressing/session-lineage/structured-session-lineage'

type ChatOptionsRecord = Pick<AgentSessionConversationView, 'options'>
type ChatEffortRecord = Pick<
  AgentSessionConversationView,
  'options' | 'provider' | 'launchDirectory' | 'location'
>
type LiveReportedModelAndEffort = {
  model: string | null
  effort: string | null
}

export type LiveChatModelAndEffort = {
  model: string | null
  effort: string | null
  effortSource: AgentConversationEffortSource | null
}

export type ChatEffortResolution = {
  effort: string | null
  effortSource: AgentConversationEffortSource | null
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

/** A chat's effort pick: its running child's reported effort when known, else its saved `options.effort`, else null. */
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

function openCodeChat(
  record: Pick<AgentSessionConversationView, 'provider'> | null | undefined
): boolean {
  return record?.provider === 'opencode' || record?.provider === 'opencode2'
}

/** A saved effort's source before any async OpenCode `default` normalization. */
export function savedChatEffortSource(
  record: Pick<AgentSessionConversationView, 'provider'> | null | undefined,
  effort: string | null
): AgentConversationEffortSource | null {
  if (effort === null) {
    return null
  }
  return effort === OPENCODE_DEFAULT_VARIANT && openCodeChat(record) ? 'default' : 'saved'
}

const OPENCODE_DEFAULT_EFFORT_CACHE_MS = 5_000
const OPENCODE_CONFIG_ENV_KEYS = [
  'HOME',
  'USERPROFILE',
  'XDG_CONFIG_HOME',
  'OPENCODE_CONFIG',
  'OPENCODE_CONFIG_DIR',
  'OPENCODE_CONFIG_CONTENT'
] as const

type OpenCodeDefaultEffortCacheEntry = {
  key: string
  expiresAt: number
  efforts: Promise<ReadonlyMap<string, string>>
}
let openCodeDefaultEffortCache: OpenCodeDefaultEffortCacheEntry | null = null

function openCodeConfigEnvironment(): Readonly<Record<string, string>> {
  const env: Record<string, string> = {}
  for (const key of OPENCODE_CONFIG_ENV_KEYS) {
    const value = process.env[key]
    if (value !== undefined) {
      env[key] = value
    }
  }
  return env
}

function readOpenCodeDefaultEffortsCached(input: {
  env: Readonly<Record<string, string>>
  homePath: string
  directory: string
}): Promise<ReadonlyMap<string, string>> {
  const key = JSON.stringify([input.homePath, input.directory, input.env])
  const now = Date.now()
  if (openCodeDefaultEffortCache?.key === key && openCodeDefaultEffortCache.expiresAt > now) {
    return openCodeDefaultEffortCache.efforts
  }
  const efforts = readOpenCodeConfigDefaultEfforts(input).catch(() => new Map<string, string>())
  openCodeDefaultEffortCache = {
    key,
    expiresAt: now + OPENCODE_DEFAULT_EFFORT_CACHE_MS,
    efforts
  }
  return efforts
}

async function readOpenCodeChatDefaultEffort(
  record: ChatEffortRecord | null | undefined,
  model: string | null
): Promise<string | null> {
  if (!record || !model) {
    return null
  }
  const location = record.location
  if (location && !isNativeLocalLocation(location)) {
    return null
  }
  try {
    const homePath = homedir()
    const directory = record.launchDirectory?.trim() || homePath
    const efforts = await readOpenCodeDefaultEffortsCached({
      env: openCodeConfigEnvironment(),
      homePath,
      directory
    })
    return efforts.get(model) ?? null
  } catch {
    return null
  }
}

/** Resolve a chat's effort and its source; an OpenCode `default` sentinel uses its config's effective level. */
export async function resolveChatEffort(input: {
  liveEffort?: string | null
  record?: ChatEffortRecord | null
  model?: string | null
}): Promise<ChatEffortResolution> {
  const liveEffort = normalizeOptionalField(input.liveEffort, AGENT_MODEL_MAX_LENGTH) ?? null
  const savedEffort =
    liveEffort === null
      ? (normalizeOptionalField(input.record?.options?.effort, AGENT_MODEL_MAX_LENGTH) ?? null)
      : null
  const raw = liveEffort ?? savedEffort
  if (raw === null) {
    return { effort: null, effortSource: null }
  }
  if (raw === OPENCODE_DEFAULT_VARIANT && openCodeChat(input.record)) {
    const effective = await readOpenCodeChatDefaultEffort(input.record, input.model ?? null)
    return { effort: effective ?? raw, effortSource: 'default' }
  }
  return { effort: raw, effortSource: liveEffort !== null ? 'reported' : 'saved' }
}

/** The installed chat host's live child current model and effort; nulls without a ready child on this host. */
export async function readLiveChatModelAndEffort(
  sessionId: string
): Promise<LiveReportedModelAndEffort> {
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
    return { model: null, effort: null, effortSource: null }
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
  let live: LiveReportedModelAndEffort = { model: null, effort: null }
  try {
    live = args.liveModel
      ? { model: (await args.liveModel(liveSessionId)) ?? null, effort: null }
      : await readLiveChatModelAndEffort(liveSessionId)
  } catch {
    live = { model: null, effort: null }
  }
  const model = chatModelFrom({ liveModel: live.model, record })
  const { effort, effortSource } = await resolveChatEffort({
    liveEffort: live.effort,
    record,
    model
  })
  return { model, effort, effortSource }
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
        const { model, effort, effortSource } = await readChatModelAndEffort({
          store,
          sessionId: row.orcaSessionId
        })
        row.model = model
        row.effort = effort
        row.effortSource = effortSource
        return
      }
      row.model = terminalAgentModel(row.paneKey)
      row.effort = null
      row.effortSource = null
    })
  )
}

function readRecord(
  store: AgentSessionRecordReader | null,
  sessionId: string
): ChatEffortRecord | null {
  try {
    return store?.getRecord(sessionId) ?? null
  } catch {
    return null
  }
}
