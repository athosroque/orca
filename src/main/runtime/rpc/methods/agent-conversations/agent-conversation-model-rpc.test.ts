import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentListResult,
  AgentShowResult
} from '../../../../../shared/agent-conversations/agent-conversation-contracts'
import type { AgentSessionConversationView } from '../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { agentSessionConversationView } from '../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import type { RuntimeWorktreePsResult } from '../../../../../shared/worktree/catalog/runtime-worktree-contracts'
import { AGENT_CONVERSATION_METHODS } from './agent-conversation-methods'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { partialRuntimeStore } from '../../../construction/test-context/runtime-store-partial-fixture'
import { scaleRecord } from '../../../agent-session/records/agent-session-scale.test-fixture'
import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { agentHookServer } from '../../../../agent-hooks/server/agent-hook-server'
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
  options?: Record<string, string>,
  provider = 'claude'
): AgentSessionConversationView {
  return agentSessionConversationView({
    ...scaleRecord(sessionId, 'workspace-1'),
    provider,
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
  liveModelAndEffort: (
    sessionId: string
  ) => Promise<{ model: string | null; effort: string | null }>
) {
  const byId = new Map(records.map((record) => [record.sessionId, record]))
  const store = {
    getConversation: (id: string) => byId.get(id) ?? null,
    listConversations: () => [...records],
    getVisibleSessionTabIndex: () => ({ present: false, sessionIds: [] }),
    latestClearedFrom: () => null,
    listClearedFrom: () => []
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the code under test reads only deps.store and reads.liveModelAndEffort.
  setStructuredAgentSessionHost({
    deps: { store },
    reads: { liveModelAndEffort }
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

let tempRoot: string | undefined

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  if (tempRoot) {
    await rm(tempRoot, { recursive: true, force: true })
    tempRoot = undefined
  }
})

async function writeOpenCodeDefaultEffort(model: string, effort: string): Promise<void> {
  tempRoot = await mkdtemp(join(tmpdir(), 'orca-agent-rpc-effort-'))
  const file = join(tempRoot, 'opencode.json')
  const slash = model.indexOf('/')
  const provider = model.slice(0, slash)
  const modelKey = model.slice(slash + 1)
  await writeFile(
    file,
    JSON.stringify({
      provider: {
        [provider]: {
          models: { [modelKey]: { variants: { default: { reasoningEffort: effort } } } }
        }
      }
    })
  )
  vi.stubEnv('OPENCODE_CONFIG', file)
  vi.stubEnv('OPENCODE_CONFIG_CONTENT', '')
}

function worktreePs(agent: {
  paneKey: string
  orcaSessionId: string
  agent?: string
}): RuntimeWorktreePsResult {
  return fake<RuntimeWorktreePsResult>({
    worktrees: [
      {
        worktreeId: 'workspace-1',
        displayName: 'Project',
        repo: 'orca',
        workspaceKind: 'folder-workspace',
        hostId: 'local',
        agents: [
          {
            paneKey: agent.paneKey,
            orcaSessionId: agent.orcaSessionId,
            state: 'done',
            agentType: agent.agent ?? 'opencode',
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
}

function mockPlace(paneKey: string) {
  vi.spyOn(agentHookServer, 'getPublicStatusSnapshotForPane').mockImplementation((key) =>
    key === paneKey
      ? [
          fake({
            paneKey,
            worktreeId: 'workspace-1',
            connectionId: null,
            structuredHost: { kind: 'local' },
            state: 'working',
            agentType: 'opencode',
            prompt: '',
            receivedAt: 1,
            stateStartedAt: 1
          })
        ]
      : []
  )
}

describe('agent list/show model and effort fields', () => {
  it("includes the live chat's current model and effort and keeps every existing list field", async () => {
    const live = vi.fn(async (sessionId: string) =>
      sessionId === LIVE
        ? { model: 'opencode-go/deepseek-v4.1-flash', effort: 'high' }
        : { model: null, effort: null }
    )
    installHost([chatRecord(LIVE, { model: 'saved/model', effort: 'low' })], live)
    const runtime = new OrcaRuntimeService(partialRuntimeStore())
    vi.spyOn(runtime, 'getWorktreePs').mockResolvedValue(
      worktreePs({ paneKey: chatPaneKey(LIVE), orcaSessionId: LIVE })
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
      effort: 'high',
      effortSource: 'reported',
      updatedAt: 2
    })
    expect(live).toHaveBeenCalledTimes(1)
  })

  it('normalizes an OpenCode default effort and includes effortSource in agent list and show', async () => {
    await writeOpenCodeDefaultEffort('opencode-go/agent-default-live', 'max')
    const live = vi.fn(async () => ({
      model: 'opencode-go/agent-default-live',
      effort: 'default'
    }))
    installHost([chatRecord(LIVE, { model: 'saved/model', effort: 'low' }, 'opencode')], live)
    const runtime = new OrcaRuntimeService(partialRuntimeStore())
    const paneKey = chatPaneKey(LIVE)
    vi.spyOn(runtime, 'getWorktreePs').mockResolvedValue(
      worktreePs({ paneKey, orcaSessionId: LIVE, agent: 'opencode' })
    )
    mockPlace(paneKey)

    const list = fake<AgentListResult>(await dispatch('agent.list', {}, runtime))
    expect(list.agents[0]).toMatchObject({
      model: 'opencode-go/agent-default-live',
      effort: 'max',
      effortSource: 'default'
    })

    const show = fake<AgentShowResult>(
      await dispatch('agent.show', { id: `orca_session_id:${LIVE}` }, runtime)
    )
    expect(show).toMatchObject({
      model: 'opencode-go/agent-default-live',
      effort: 'max',
      effortSource: 'default'
    })
    expect(show.places[0]).toMatchObject({
      model: 'opencode-go/agent-default-live',
      effort: 'max',
      effortSource: 'default'
    })
  })

  it('normalizes a saved OpenCode default effort for a closed chat in agent show', async () => {
    await writeOpenCodeDefaultEffort('opencode-go/agent-default-saved', 'xhigh')
    installHost(
      [
        chatRecord(
          CLOSED,
          { model: 'opencode-go/agent-default-saved', effort: 'default' },
          'opencode'
        )
      ],
      async () => ({ model: null, effort: null })
    )
    const runtime = new OrcaRuntimeService(partialRuntimeStore())

    const result = fake<AgentShowResult>(await dispatch('agent.show', { id: CLOSED }, runtime))
    expect(result).toMatchObject({
      orcaSessionId: CLOSED,
      kind: 'chat',
      model: 'opencode-go/agent-default-saved',
      effort: 'xhigh',
      effortSource: 'default',
      places: []
    })
  })

  it("includes the live chat's current model and effort in agent show and its places", async () => {
    const live = vi.fn(async (sessionId: string) =>
      sessionId === LIVE
        ? { model: 'openai/gpt-live', effort: 'max' }
        : { model: null, effort: null }
    )
    installHost([chatRecord(LIVE, { model: 'saved/model', effort: 'low' })], live)
    const runtime = new OrcaRuntimeService(partialRuntimeStore())
    const paneKey = chatPaneKey(LIVE)
    vi.spyOn(agentHookServer, 'getPublicStatusSnapshotForPane').mockImplementation((key) =>
      key === paneKey
        ? [
            fake({
              paneKey,
              worktreeId: 'workspace-1',
              connectionId: null,
              structuredHost: { kind: 'local' },
              state: 'working',
              agentType: 'opencode',
              prompt: '',
              receivedAt: 1,
              stateStartedAt: 1
            })
          ]
        : []
    )

    const result = fake<AgentShowResult>(
      await dispatch('agent.show', { id: `orca_session_id:${LIVE}` }, runtime)
    )
    expect(result).toMatchObject({
      orcaSessionId: LIVE,
      kind: 'chat',
      model: 'openai/gpt-live',
      effort: 'max',
      effortSource: 'reported'
    })
    expect(result.places).toHaveLength(1)
    expect(result.places[0]).toMatchObject({
      model: 'openai/gpt-live',
      effort: 'max',
      effortSource: 'reported'
    })
  })

  it('returns the persisted model and effort of a closed/resumed chat in agent show', async () => {
    installHost(
      [chatRecord(CLOSED, { model: 'opencode-go/glm-5.3', effort: 'medium' })],
      async () => ({ model: null, effort: null })
    )
    const runtime = new OrcaRuntimeService(partialRuntimeStore())

    const result = fake<AgentShowResult>(await dispatch('agent.show', { id: CLOSED }, runtime))
    expect(result).toMatchObject({
      orcaSessionId: CLOSED,
      kind: 'chat',
      model: 'opencode-go/glm-5.3',
      effort: 'medium',
      effortSource: 'saved',
      places: []
    })
  })

  it('returns model, effort and effortSource null in agent show when the chat knows neither', async () => {
    installHost([chatRecord(UNKNOWN)], async () => ({ model: null, effort: null }))
    const runtime = new OrcaRuntimeService(partialRuntimeStore())

    const result = fake<AgentShowResult>(await dispatch('agent.show', { id: UNKNOWN }, runtime))
    expect(result).toMatchObject({
      orcaSessionId: UNKNOWN,
      kind: 'chat',
      model: null,
      effort: null,
      effortSource: null
    })
  })
})
