import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentConversationRow } from '../../../shared/agent-conversations/agent-conversation-contracts'
import { agentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { AgentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { scaleRecord } from '../agent-session/records/agent-session-scale.test-fixture'
import type { AgentSessionRecordReader } from '../orchestration/addressing/session-lineage/structured-session-lineage'
import {
  attachAgentConversationModels,
  chatEffortFrom,
  chatModelFrom,
  readChatModel,
  readChatModelAndEffort
} from './agent-conversation-model'

vi.mock('electron', () => ({
  BrowserWindow: { fromId: vi.fn(() => null) },
  webContents: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  app: { getPath: vi.fn(() => '/tmp') }
}))

const LIVE = '00000000-0000-4000-8000-0000000000a1'
const ROOT = '00000000-0000-4000-8000-0000000000a2'
const SUCCESSOR = '00000000-0000-4000-8000-0000000000a3'
const UNKNOWN = '00000000-0000-4000-8000-0000000000a4'

function record(
  sessionId: string,
  options?: Record<string, string>,
  extra: Partial<Parameters<typeof agentSessionConversationView>[0]> = {}
): AgentSessionConversationView {
  return agentSessionConversationView({
    ...scaleRecord(sessionId),
    ...(options ? { options } : { options: undefined }),
    ...extra
  })
}

function reader(records: readonly AgentSessionConversationView[]): AgentSessionRecordReader {
  const byId = new Map(records.map((entry) => [entry.sessionId, entry]))
  return {
    getRecord: (id) => byId.get(id) ?? null,
    listRecords: () => [...records],
    latestClearedFrom: () => null,
    listClearedFrom: () => []
  }
}

function installLiveModel(liveModel: (sessionId: string) => Promise<string | null>) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readLiveChatModel reads only reads.liveModel from the installed host.
  setStructuredAgentSessionHost({ reads: { liveModel } } as unknown as StructuredAgentSessionHost)
}

function installLiveModelAndEffort(
  live: (sessionId: string) => Promise<{ model: string | null; effort: string | null }>
) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readLiveChatModelAndEffort reads only reads.liveModelAndEffort from the installed host.
  setStructuredAgentSessionHost({
    reads: { liveModelAndEffort: live }
  } as unknown as StructuredAgentSessionHost)
}

afterEach(() => {
  setStructuredAgentSessionHost(null)
  vi.restoreAllMocks()
})

describe('chat model resolution', () => {
  it("prefers the live child's currentModelId over the saved option", async () => {
    const liveModel = vi.fn(async (sessionId: string) =>
      sessionId === LIVE ? 'opencode-go/deepseek-v4.1-flash' : null
    )
    installLiveModel(liveModel)
    const store = reader([record(LIVE, { model: 'opencode-go/glm-5.3' })])

    await expect(readChatModel({ store, sessionId: LIVE })).resolves.toBe(
      'opencode-go/deepseek-v4.1-flash'
    )
    expect(liveModel).toHaveBeenCalledWith(LIVE)
  })

  it('uses the persisted options.model of a closed or resumed chat when no live child runs', async () => {
    installLiveModel(async () => null)
    const store = reader([record(LIVE, { model: 'opencode-go/glm-5.3' })])

    await expect(readChatModel({ store, sessionId: LIVE })).resolves.toBe('opencode-go/glm-5.3')
  })

  it('follows /clear lineage to the running record whose model was restored', async () => {
    installLiveModel(async () => null)
    const store = reader([
      record(
        ROOT,
        { model: 'old-model' },
        {
          conversationCommand: {
            command: 'clear',
            phase: 'committed',
            state: 'completed',
            replacementSessionId: SUCCESSOR,
            operationId: 'clear-1',
            callerKey: 'test'
          }
        }
      ),
      record(SUCCESSOR, { model: 'restored-model' })
    ])

    await expect(readChatModel({ store, sessionId: ROOT })).resolves.toBe('restored-model')
  })

  it('returns null when neither a live currentModelId nor a saved model is known', async () => {
    installLiveModel(async () => null)
    const store = reader([record(UNKNOWN)])

    await expect(readChatModel({ store, sessionId: UNKNOWN })).resolves.toBeNull()
    expect(chatModelFrom({})).toBeNull()
  })
})

describe('chat effort resolution', () => {
  it("prefers the live child's effort and model over saved options in one read", async () => {
    const live = vi.fn(async (sessionId: string) =>
      sessionId === LIVE
        ? { model: 'opencode-go/deepseek-v4.1-flash', effort: 'high' }
        : { model: null, effort: null }
    )
    installLiveModelAndEffort(live)
    const store = reader([record(LIVE, { model: 'opencode-go/glm-5.3', effort: 'low' })])

    await expect(readChatModelAndEffort({ store, sessionId: LIVE })).resolves.toEqual({
      model: 'opencode-go/deepseek-v4.1-flash',
      effort: 'high'
    })
    expect(live).toHaveBeenCalledTimes(1)
    expect(live).toHaveBeenCalledWith(LIVE)
  })

  it('uses the persisted options.effort of a closed or resumed chat when no live child runs', async () => {
    installLiveModelAndEffort(async () => ({ model: null, effort: null }))
    const store = reader([record(LIVE, { model: 'opencode-go/glm-5.3', effort: '  medium  ' })])

    await expect(readChatModelAndEffort({ store, sessionId: LIVE })).resolves.toEqual({
      model: 'opencode-go/glm-5.3',
      effort: 'medium'
    })
  })

  it('returns effort null when neither a live nor a saved effort is known, leaving the model unchanged', async () => {
    installLiveModelAndEffort(async () => ({ model: null, effort: null }))
    const store = reader([record(UNKNOWN, { model: 'saved/model' })])

    await expect(readChatModelAndEffort({ store, sessionId: UNKNOWN })).resolves.toEqual({
      model: 'saved/model',
      effort: null
    })
    await expect(readChatModel({ store, sessionId: UNKNOWN })).resolves.toBe('saved/model')
    expect(chatEffortFrom({})).toBeNull()
    expect(chatEffortFrom({ record: record(UNKNOWN, { effort: '   ' }) })).toBeNull()
  })

  it('follows /clear lineage to the running record for saved and live effort', async () => {
    const storeFor = () =>
      reader([
        record(
          ROOT,
          { model: 'old-model', effort: 'low' },
          {
            conversationCommand: {
              command: 'clear',
              phase: 'committed',
              state: 'completed',
              replacementSessionId: SUCCESSOR,
              operationId: 'clear-1',
              callerKey: 'test'
            }
          }
        ),
        record(SUCCESSOR, { model: 'restored-model', effort: 'high' })
      ])
    installLiveModelAndEffort(async () => ({ model: null, effort: null }))
    await expect(readChatModelAndEffort({ store: storeFor(), sessionId: ROOT })).resolves.toEqual({
      model: 'restored-model',
      effort: 'high'
    })

    const live = vi.fn(async (sessionId: string) => ({
      model: null,
      effort: sessionId === SUCCESSOR ? 'max' : null
    }))
    installLiveModelAndEffort(live)
    await expect(readChatModelAndEffort({ store: storeFor(), sessionId: ROOT })).resolves.toEqual({
      model: 'restored-model',
      effort: 'max'
    })
    expect(live).toHaveBeenCalledWith(SUCCESSOR)
  })

  it('leaves effort null for terminal agents', async () => {
    const rows: AgentConversationRow[] = [
      {
        orcaSessionId: null,
        kind: 'terminal',
        agent: 'claude',
        state: 'done',
        worktreeId: 'workspace-1',
        workspace: 'Project',
        paneKey: 'terminal-pane-without-status',
        title: null,
        lastAssistantMessage: null,
        model: null,
        effort: null,
        updatedAt: 1
      }
    ]

    await attachAgentConversationModels(rows, null)
    expect(rows[0]).toMatchObject({ model: null, effort: null })
  })
})
