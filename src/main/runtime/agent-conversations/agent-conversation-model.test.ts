import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

async function writeOpenCodeConfig(models: Record<string, unknown>): Promise<void> {
  tempRoot = await mkdtemp(join(tmpdir(), 'orca-chat-effort-'))
  const file = join(tempRoot, 'opencode.json')
  const provider: Record<string, { models: Record<string, unknown> }> = {}
  for (const [id, config] of Object.entries(models)) {
    const slash = id.indexOf('/')
    const providerId = id.slice(0, slash)
    const modelKey = id.slice(slash + 1)
    ;(provider[providerId] ??= { models: {} }).models[modelKey] = config
  }
  await writeFile(file, JSON.stringify({ provider }))
  vi.stubEnv('OPENCODE_CONFIG', file)
  vi.stubEnv('OPENCODE_CONFIG_CONTENT', '')
}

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
      effort: 'high',
      effortSource: 'reported'
    })
    expect(live).toHaveBeenCalledTimes(1)
    expect(live).toHaveBeenCalledWith(LIVE)
  })

  it('normalizes an OpenCode live default effort from its config without changing the model', async () => {
    await writeOpenCodeConfig({
      'opencode-go/default-live': {
        variants: { default: { reasoningEffort: 'max' } }
      }
    })
    installLiveModelAndEffort(async () => ({
      model: 'opencode-go/default-live',
      effort: 'default'
    }))
    const store = reader([
      record(LIVE, { model: 'saved/model', effort: 'low' }, { provider: 'opencode' })
    ])

    await expect(readChatModelAndEffort({ store, sessionId: LIVE })).resolves.toEqual({
      model: 'opencode-go/default-live',
      effort: 'max',
      effortSource: 'default'
    })
  })

  it('normalizes a saved OpenCode default effort from model options and reasoningEffort fallbacks', async () => {
    await writeOpenCodeConfig({
      'opencode-go/default-saved-options': {
        variants: { default: {} },
        options: { reasoningEffort: 'high' }
      },
      'opencode-go/default-saved-field': { reasoningEffort: 'xhigh' }
    })
    installLiveModelAndEffort(async () => ({ model: null, effort: null }))
    const store = reader([
      record(
        LIVE,
        { model: 'opencode-go/default-saved-options', effort: 'default' },
        { provider: 'opencode' }
      ),
      record(
        SUCCESSOR,
        { model: 'opencode-go/default-saved-field', effort: 'default' },
        { provider: 'opencode2' }
      )
    ])

    await expect(readChatModelAndEffort({ store, sessionId: LIVE })).resolves.toEqual({
      model: 'opencode-go/default-saved-options',
      effort: 'high',
      effortSource: 'default'
    })
    await expect(readChatModelAndEffort({ store, sessionId: SUCCESSOR })).resolves.toEqual({
      model: 'opencode-go/default-saved-field',
      effort: 'xhigh',
      effortSource: 'default'
    })
  })

  it('keeps default and source default when OpenCode config has no usable effort', async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'orca-chat-effort-missing-'))
    vi.stubEnv('OPENCODE_CONFIG', join(tempRoot, 'missing.json'))
    vi.stubEnv('OPENCODE_CONFIG_CONTENT', '{ not valid jsonc')
    installLiveModelAndEffort(async () => ({
      model: 'opencode-go/no-config-model',
      effort: 'default'
    }))
    const store = reader([record(LIVE, {}, { provider: 'opencode' })])

    await expect(readChatModelAndEffort({ store, sessionId: LIVE })).resolves.toEqual({
      model: 'opencode-go/no-config-model',
      effort: 'default',
      effortSource: 'default'
    })
  })

  it('keeps an explicit OpenCode live effort as reported and non-OpenCode default as picked', async () => {
    installLiveModelAndEffort(async (sessionId) =>
      sessionId === LIVE
        ? { model: 'opencode-go/explicit-live', effort: 'max' }
        : { model: 'other/model', effort: 'default' }
    )
    const store = reader([
      record(LIVE, { effort: 'low' }, { provider: 'opencode' }),
      record(SUCCESSOR, { effort: 'low' })
    ])

    await expect(readChatModelAndEffort({ store, sessionId: LIVE })).resolves.toEqual({
      model: 'opencode-go/explicit-live',
      effort: 'max',
      effortSource: 'reported'
    })
    await expect(readChatModelAndEffort({ store, sessionId: SUCCESSOR })).resolves.toEqual({
      model: 'other/model',
      effort: 'default',
      effortSource: 'reported'
    })
  })

  it('uses the persisted options.effort of a closed or resumed chat when no live child runs', async () => {
    installLiveModelAndEffort(async () => ({ model: null, effort: null }))
    const store = reader([record(LIVE, { model: 'opencode-go/glm-5.3', effort: '  medium  ' })])

    await expect(readChatModelAndEffort({ store, sessionId: LIVE })).resolves.toEqual({
      model: 'opencode-go/glm-5.3',
      effort: 'medium',
      effortSource: 'saved'
    })
  })

  it('returns effort null when neither a live nor a saved effort is known, leaving the model unchanged', async () => {
    installLiveModelAndEffort(async () => ({ model: null, effort: null }))
    const store = reader([record(UNKNOWN, { model: 'saved/model' })])

    await expect(readChatModelAndEffort({ store, sessionId: UNKNOWN })).resolves.toEqual({
      model: 'saved/model',
      effort: null,
      effortSource: null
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
      effort: 'high',
      effortSource: 'saved'
    })

    const live = vi.fn(async (sessionId: string) => ({
      model: null,
      effort: sessionId === SUCCESSOR ? 'max' : null
    }))
    installLiveModelAndEffort(live)
    await expect(readChatModelAndEffort({ store: storeFor(), sessionId: ROOT })).resolves.toEqual({
      model: 'restored-model',
      effort: 'max',
      effortSource: 'reported'
    })
    expect(live).toHaveBeenCalledWith(SUCCESSOR)
  })

  it('normalizes an OpenCode default sentinel on the running /clear successor', async () => {
    await writeOpenCodeConfig({
      'opencode-go/default-clear': {
        variants: { default: { reasoningEffort: 'max' } }
      }
    })
    const store = reader([
      record(
        ROOT,
        { model: 'old-model', effort: 'low' },
        {
          provider: 'opencode',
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
      record(
        SUCCESSOR,
        { model: 'opencode-go/default-clear', effort: 'default' },
        { provider: 'opencode' }
      )
    ])
    installLiveModelAndEffort(async () => ({ model: null, effort: null }))

    await expect(readChatModelAndEffort({ store, sessionId: ROOT })).resolves.toEqual({
      model: 'opencode-go/default-clear',
      effort: 'max',
      effortSource: 'default'
    })
  })

  it('leaves effort and effortSource null for terminal agents', async () => {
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
        effortSource: null,
        updatedAt: 1
      }
    ]

    await attachAgentConversationModels(rows, null)
    expect(rows[0]).toMatchObject({ model: null, effort: null, effortSource: null })
  })
})
