import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { AgentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { scaleRecord } from '../agent-session/records/agent-session-scale.test-fixture'
import type { AgentSessionRecordReader } from '../orchestration/addressing/session-lineage/structured-session-lineage'
import { chatModelFrom, readChatModel } from './agent-conversation-model'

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
