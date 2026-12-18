import { describe, expect, it } from 'vitest'
import { botChatRowSchema } from './host-bots-operations'

const CHAT = {
  id: 'chat-1',
  title: 'Release triage',
  lastActivityAt: 100,
  lastAsked: null,
  lastSaid: null,
  home: false,
  self: false,
  closed: false
}

describe('botChatRowSchema effortSource', () => {
  it('defaults an older host that omits effortSource to null', () => {
    expect(botChatRowSchema.parse(CHAT).effortSource).toBeNull()
  })

  it('keeps reported, default and saved sources and treats an unknown one as null', () => {
    for (const effortSource of ['reported', 'default', 'saved'] as const) {
      expect(botChatRowSchema.parse({ ...CHAT, effortSource }).effortSource).toBe(effortSource)
    }
    expect(botChatRowSchema.parse({ ...CHAT, effortSource: 'other' }).effortSource).toBeNull()
  })
})
