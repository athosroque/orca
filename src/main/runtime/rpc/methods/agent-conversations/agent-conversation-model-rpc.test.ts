import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentListResult,
  AgentShowResult
} from '../../../../../shared/agent-conversations/agent-conversation-contracts'
import type { AgentSessionConversationView } from '../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { agentSessionConversationView } from '../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { AGENT_CONVERSATION_METHODS } from './agent-conversation-methods'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { partialRuntimeStore } from '../../../construction/test-context/runtime-store-partial-fixture'
import { scaleRecord } from '../../../agent-session/records/agent-session-scale.test-fixture'
import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { RpcDispatcher } from '../../dispatcher'

vi.mock('electron', () => ({
  BrowserWindow: { fromId: vi.fn(() => null) },
  webContents: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  app: { getPath: vi.fn(() => '/tmp') }
}))

function fake<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test fake carries only the fields the code under test reads.
  return value as T
}

const LIVE = '00000000-0000-4000-8000-0000000000b1'
const CLOSED = '00000000-0000-4000-8000-0000000000b2'
const UNKNOWN = '00000000-0000-4000-8000-0000000000b3'

function chatRecord(
  sessionId: string,
  options?: Record<string, string>
): AgentSessionConversationView {
  return agentSessionConversationView({
    ...scaleRecord(sessionId, 'workspace-1'),
    ...(options ? { options } : { options: undefined }),
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'workspace-1',
      workspaceKind: 'folder'
    }
  })
}

function installHost(
  records: readonly AgentSessionConversationView[],
  liveModel: (sessionId: string) => Promise<string | null>
) {
  const byId = new Map(records.map((record) => [record.sessionId, record]))
  const store = {
    getConversation: (id: string) => byId.get(id) ?? null,
    listConversations: () => [...records],
    getVisibleSessionTabIndex: () => ({ present: false, sessionIds: [] }),
    latestClearedFrom: () => null,
    listClearedFrom: () => []
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the code under test reads only deps.store and reads.liveModel.
  setStructuredAgentSessionHost({
    deps: { store },
    reads: { liveModel }
  } as unknown as StructuredAgentSessionHost)
}

async function dispatch(method: string, params: unknown, runtime: OrcaRuntimeService) {
  const response = await new RpcDispatcher({
    runtime,
    methods: AGENT_CONVERSATION_METHODS
  }).dispatch({ id: '1', authToken: 'x', method, params })
  if (!response.ok) {
    throw new Error(JSON.stringify(response))
  }
  return response.result
}

afterEach(() => {
  setStructuredAgentSessionHost(null)
  vi.restoreAllMocks()
})

describe('agent list/show model field', () => {
  it("includes the live chat's currentModelId and keeps every existing list field", async () => {
    installHost([chatRecord(LIVE, { model: 'saved/model' })], async (sessionId) =>
      sessionId === LIVE ? 'opencode-go/deepseek-v4.1-flash' : null
    )
    const runtime = new OrcaRuntimeService(partialRuntimeStore())
    vi.spyOn(runtime, 'getWorktreePs').mockResolvedValue(
      fake({
        worktrees: [
          {
            worktreeId: 'workspace-1',
            displayName: 'Project',
            repo: 'orca',
            workspaceKind: 'folder-workspace',
            hostId: 'local',
            agents: [
              {
                paneKey: chatPaneKey(LIVE),
                orcaSessionId: LIVE,
                state: 'done',
                agentType: 'opencode',
                prompt: '',
                taskTitle: null,
                displayName: null,
                conversationName: 'Lead chat',
                lastAssistantMessage: 'done',
                toolName: null,
                toolInput: null,
                interrupted: false,
                stateStartedAt: 1,
                updatedAt: 2
              }
            ]
          }
        ],
        truncated: false,
        hostScope: { hostIds: ['local'], omittedHostIds: [] }
      })
    )

    const result = fake<AgentListResult>(await dispatch('agent.list', {}, runtime))
    expect(result).toMatchObject({
      truncated: false,
      hostScope: { hostIds: ['local'], omittedHostIds: [] }
    })
    expect(result.agents).toHaveLength(1)
    expect(result.agents[0]).toMatchObject({
      orcaSessionId: LIVE,
      kind: 'chat',
      agent: 'opencode',
      state: 'done',
      worktreeId: 'workspace-1',
      workspace: 'Project',
      hostId: 'local',
      paneKey: chatPaneKey(LIVE),
      title: 'Lead chat',
      lastAssistantMessage: 'done',
      model: 'opencode-go/deepseek-v4.1-flash',
      updatedAt: 2
    })
  })

  it("includes the live chat's currentModelId in agent show", async () => {
    installHost([chatRecord(LIVE, { model: 'saved/model' })], async (sessionId) =>
      sessionId === LIVE ? 'openai/gpt-live' : null
    )
    const runtime = new OrcaRuntimeService(partialRuntimeStore())

    const result = fake<AgentShowResult>(
      await dispatch('agent.show', { id: `orca_session_id:${LIVE}` }, runtime)
    )
    expect(result).toMatchObject({
      orcaSessionId: LIVE,
      kind: 'chat',
      model: 'openai/gpt-live',
      places: []
    })
  })

  it('returns the persisted model of a closed/resumed chat in agent show', async () => {
    installHost([chatRecord(CLOSED, { model: 'opencode-go/glm-5.3' })], async () => null)
    const runtime = new OrcaRuntimeService(partialRuntimeStore())

    const result = fake<AgentShowResult>(await dispatch('agent.show', { id: CLOSED }, runtime))
    expect(result).toMatchObject({
      orcaSessionId: CLOSED,
      kind: 'chat',
      model: 'opencode-go/glm-5.3',
      places: []
    })
  })

  it('returns model null in agent show when the chat model is unknown', async () => {
    installHost([chatRecord(UNKNOWN)], async () => null)
    const runtime = new OrcaRuntimeService(partialRuntimeStore())

    const result = fake<AgentShowResult>(await dispatch('agent.show', { id: UNKNOWN }, runtime))
    expect(result).toMatchObject({ orcaSessionId: UNKNOWN, kind: 'chat', model: null })
  })
})
