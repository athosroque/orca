import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import type { BotChatRow } from '../../../../shared/bots/bot-chat-row'
import type { AgentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { agentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { RpcContext } from '../core'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { scaleRecord } from '../../agent-session/records/agent-session-scale.test-fixture'
import { BOT_CHATS_METHODS } from './bots-chats'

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

const LIVE = '00000000-0000-4000-8000-0000000000d1'
const CLOSED = '00000000-0000-4000-8000-0000000000d2'
const UNKNOWN = '00000000-0000-4000-8000-0000000000d3'
const BOT_ID = 'bot-model'
const HOME = folderWorkspaceKey('home')

function homeRecord(
  sessionId: string,
  fields: {
    title: string
    at: number
    prompt: string
    reply: string
    options?: Record<string, string>
    provider?: string
  }
): AgentSessionConversationView {
  return agentSessionConversationView({
    ...scaleRecord(sessionId, HOME),
    ...(fields.provider ? { provider: fields.provider } : {}),
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: HOME,
      workspaceKind: 'folder'
    },
    conversationName: fields.title,
    options: fields.options,
    lastTurn: {
      state: 'settled',
      at: fields.at,
      prompt: fields.prompt,
      reply: fields.reply
    }
  })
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

async function writeOpenCodeDefaultEfforts(models: Record<string, string>): Promise<void> {
  tempRoot = await mkdtemp(join(tmpdir(), 'orca-bot-chats-effort-'))
  const file = join(tempRoot, 'opencode.json')
  const provider: Record<string, { models: Record<string, unknown> }> = {}
  for (const [id, effort] of Object.entries(models)) {
    const slash = id.indexOf('/')
    const providerId = id.slice(0, slash)
    const modelKey = id.slice(slash + 1)
    ;(provider[providerId] ??= { models: {} }).models[modelKey] = {
      variants: { default: { reasoningEffort: effort } }
    }
  }
  await writeFile(file, JSON.stringify({ provider }))
  vi.stubEnv('OPENCODE_CONFIG', file)
  vi.stubEnv('OPENCODE_CONFIG_CONTENT', '')
}

function botChatsContext(
  records: readonly AgentSessionConversationView[],
  visible: readonly string[],
  live: (sessionId: string) => Promise<{ model: string | null; effort: string | null }>
) {
  const byId = new Map(records.map((record) => [record.sessionId, record]))
  const store = {
    getConversation: (id: string) => byId.get(id) ?? null,
    listConversations: () => records,
    getVisibleSessionTabIndex: () => ({ present: true, sessionIds: visible }),
    isSessionInBackground: () => false,
    latestClearedFrom: () => null,
    listClearedFrom: () => []
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the code under test reads only deps.store and reads.liveModelAndEffort.
  setStructuredAgentSessionHost({
    deps: { store },
    reads: { liveModelAndEffort: live }
  } as unknown as StructuredAgentSessionHost)
  const bot = fake<Bot>({
    id: BOT_ID,
    name: 'Model Bot',
    folderWorkspaceId: 'home',
    chatSessionId: visible[0] ?? '',
    shares: []
  })
  const db = {
    getWorkerTerminalResourceByProcessIncarnation: () => undefined,
    hasRecordedStructuredWorkerSession: () => false
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these runtime members.
  return {
    bot,
    context: {
      pairedDeviceId: undefined,
      runtime: {
        bots: { assertEnabled: () => {}, enabled: () => true, list: () => [bot] },
        lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
        ensureStructuredAgentSessionHost: async () => {},
        getOrchestrationDb: () => db
      }
    } as unknown as RpcContext
  }
}

describe('bots.chats model and effort fields', () => {
  it("adds each chat's live or saved model and effort without breaking its existing fields", async () => {
    const records = [
      homeRecord(LIVE, {
        title: 'Home',
        at: 300,
        prompt: 'oi',
        reply: 'olá',
        options: { model: 'saved/model', effort: 'low' }
      }),
      homeRecord(CLOSED, {
        title: 'Closed chat',
        at: 200,
        prompt: 'old ask',
        reply: 'old reply',
        options: { model: 'opencode-go/glm-5.3', effort: 'medium' }
      }),
      homeRecord(UNKNOWN, {
        title: 'Unknown chat',
        at: 100,
        prompt: 'unknown ask',
        reply: 'unknown reply'
      })
    ]
    const byId = new Map(records.map((record) => [record.sessionId, record]))
    const store = {
      getConversation: (id: string) => byId.get(id) ?? null,
      listConversations: () => records,
      getVisibleSessionTabIndex: () => ({ present: true, sessionIds: [LIVE, UNKNOWN] }),
      isSessionInBackground: () => false,
      latestClearedFrom: () => null,
      listClearedFrom: () => []
    }
    const live = vi.fn(async (sessionId: string) =>
      sessionId === LIVE
        ? { model: 'opencode-go/deepseek-v4.1-flash', effort: 'high' }
        : { model: null, effort: null }
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the code under test reads only deps.store and reads.liveModelAndEffort.
    setStructuredAgentSessionHost({
      deps: { store },
      reads: { liveModelAndEffort: live }
    } as unknown as StructuredAgentSessionHost)
    const bot = fake<Bot>({
      id: BOT_ID,
      name: 'Model Bot',
      folderWorkspaceId: 'home',
      chatSessionId: LIVE,
      shares: []
    })
    const db = {
      getWorkerTerminalResourceByProcessIncarnation: () => undefined,
      hasRecordedStructuredWorkerSession: () => false
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these runtime members.
    const context = {
      pairedDeviceId: undefined,
      runtime: {
        bots: { assertEnabled: () => {}, enabled: () => true, list: () => [bot] },
        lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
        ensureStructuredAgentSessionHost: async () => {},
        getOrchestrationDb: () => db
      }
    } as unknown as RpcContext
    const method = BOT_CHATS_METHODS.find((entry) => entry.name === 'bots.chats')!
    const result = fake<{ bot: string; chats: BotChatRow[] }>(
      await method.handler(method.params.parse({ botId: BOT_ID, all: true }), context)
    )

    expect(result.bot).toBe('Model Bot')
    expect(result.chats.map((row) => row.id)).toEqual([LIVE, CLOSED, UNKNOWN])
    expect(result.chats.find((row) => row.id === LIVE)).toMatchObject({
      title: 'Home',
      lastActivityAt: 300,
      lastAsked: 'oi',
      lastSaid: 'olá',
      model: 'opencode-go/deepseek-v4.1-flash',
      effort: 'high',
      effortSource: 'reported',
      home: true,
      homeOf: 'owner',
      self: false,
      closed: false
    })
    expect(result.chats.find((row) => row.id === CLOSED)).toMatchObject({
      title: 'Closed chat',
      lastActivityAt: 200,
      lastAsked: 'old ask',
      lastSaid: 'old reply',
      model: 'opencode-go/glm-5.3',
      effort: 'medium',
      effortSource: 'saved',
      home: false,
      self: false,
      closed: true,
      reason: 'ended'
    })
    expect(result.chats.find((row) => row.id === UNKNOWN)).toMatchObject({
      title: 'Unknown chat',
      model: null,
      effort: null,
      effortSource: null,
      self: false,
      closed: false
    })
    expect(live).toHaveBeenCalledWith(LIVE)
    expect(live).not.toHaveBeenCalledWith(CLOSED)
  })

  it('normalizes OpenCode default efforts for open and closed chats and exposes effortSource', async () => {
    const OPEN = '00000000-0000-4000-8000-0000000000e1'
    const SAVED = '00000000-0000-4000-8000-0000000000e2'
    const NO_CONFIG = '00000000-0000-4000-8000-0000000000e3'
    await writeOpenCodeDefaultEfforts({
      'opencode-go/bot-live-default': 'max',
      'opencode-go/bot-closed-default': 'high'
    })
    const records = [
      homeRecord(OPEN, {
        title: 'Open default',
        at: 300,
        prompt: 'oi',
        reply: 'olá',
        options: { model: 'opencode-go/bot-live-default', effort: 'default' },
        provider: 'opencode'
      }),
      homeRecord(SAVED, {
        title: 'Closed default',
        at: 200,
        prompt: 'old ask',
        reply: 'old reply',
        options: { model: 'opencode-go/bot-closed-default', effort: 'default' },
        provider: 'opencode'
      }),
      homeRecord(NO_CONFIG, {
        title: 'No config default',
        at: 100,
        prompt: 'pending ask',
        reply: 'pending reply',
        options: { model: 'opencode-go/bot-no-config', effort: 'default' },
        provider: 'opencode'
      })
    ]
    const live = vi.fn(async (sessionId: string) =>
      sessionId === OPEN
        ? { model: 'opencode-go/bot-live-default', effort: 'default' }
        : sessionId === NO_CONFIG
          ? { model: 'opencode-go/bot-no-config', effort: 'default' }
          : { model: null, effort: null }
    )
    const { bot, context } = botChatsContext(records, [OPEN, NO_CONFIG], live)
    const method = BOT_CHATS_METHODS.find((entry) => entry.name === 'bots.chats')!
    const result = fake<{ bot: string; chats: BotChatRow[] }>(
      await method.handler(method.params.parse({ botId: bot.id, all: true }), context)
    )

    expect(result.chats.find((row) => row.id === OPEN)).toMatchObject({
      model: 'opencode-go/bot-live-default',
      effort: 'max',
      effortSource: 'default',
      closed: false
    })
    expect(result.chats.find((row) => row.id === SAVED)).toMatchObject({
      model: 'opencode-go/bot-closed-default',
      effort: 'high',
      effortSource: 'default',
      closed: true,
      reason: 'ended'
    })
    expect(result.chats.find((row) => row.id === NO_CONFIG)).toMatchObject({
      model: 'opencode-go/bot-no-config',
      effort: 'default',
      effortSource: 'default',
      closed: false
    })
    expect(live).not.toHaveBeenCalledWith(SAVED)
  })
})
