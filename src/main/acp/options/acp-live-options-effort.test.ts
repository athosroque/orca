import { describe, expect, it } from 'vitest'
import recorded from '../fixtures/opencode-v2.0.21-model-efforts.json'
import { OPENCODE_REACTIVE_ACP_DIALECT } from '../acp-dialects/opencode-dialect'
import {
  NewSessionResponseSchema,
  type SessionConfigOption
} from '../generated/acp-protocol.generated'
import { readAcpLiveOptions } from './acp-live-options'
import { AcpStructuredOptions } from './acp-structured-options'

const FLASH = 'opencode-go/deepseek-v4.1-flash'

function fake<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the live options read touches only spec, connection, options and turns.
  return value as T
}

function sessionFor(options: AcpStructuredOptions) {
  return fake<Parameters<typeof readAcpLiveOptions>[0]>({
    spec: { dialect: OPENCODE_REACTIVE_ACP_DIALECT },
    connection: {
      initialize: async () => ({
        agentCapabilities: { promptCapabilities: { image: false } }
      })
    },
    options,
    turns: { steersMail: false }
  })
}

function opencodeConfig(model: string, effort: string): SessionConfigOption[] {
  const select = (id: string, category: string, currentValue: string, values: string[]) => ({
    id,
    name: id,
    category,
    type: 'select' as const,
    currentValue,
    options: values.map((value) => ({ value, name: value }))
  })
  return [
    select('model', 'model', model, [model, 'opencode-go/glm-5.3']),
    select('effort', 'thought_level', effort, ['default', 'low', 'medium', 'high', 'xhigh', 'max'])
  ]
}

describe('opencode live ACP effort', () => {
  it('reports the ACP effort select currentValue to the live options reader', async () => {
    const options = new AcpStructuredOptions(OPENCODE_REACTIVE_ACP_DIALECT)
    options.adoptSession(
      NewSessionResponseSchema.parse({ ...recorded.new, sessionId: 'session-1' })
    )

    const live = await readAcpLiveOptions(sessionFor(options))
    expect(live.current).toMatchObject({
      model: 'opencode/crouton-alpha-free',
      effort: 'default'
    })
  })

  it.each(['high', 'max'] as const)(
    'writes opencode #%s as provider/model/variant and reports it as current effort',
    async (variant) => {
      const options = new AcpStructuredOptions(OPENCODE_REACTIVE_ACP_DIALECT)
      options.adoptSession({ configOptions: opencodeConfig(FLASH, 'default') }, 'new')
      expect(options.write('model', `${FLASH}#${variant}`)).toEqual({
        method: 'config',
        configId: 'model',
        value: `${FLASH}/${variant}`
      })

      options.adoptConfigOptions(opencodeConfig(FLASH, variant))
      const live = await readAcpLiveOptions(sessionFor(options))
      expect(live.current).toMatchObject({ model: FLASH, effort: variant })
      expect(options.reported()).toEqual({ model: FLASH, effort: variant })
    }
  )

  it('reports no effort when the model has no effort select (so the CLI field is null)', async () => {
    const options = new AcpStructuredOptions(OPENCODE_REACTIVE_ACP_DIALECT)
    options.adoptSession(
      NewSessionResponseSchema.parse({
        ...recorded['opencode/longcat-2.5-preview-free'],
        sessionId: 'session-1'
      })
    )

    const live = await readAcpLiveOptions(sessionFor(options))
    expect(live.current.model).toBe('opencode/longcat-2.5-preview-free')
    expect(live.current.effort).toBeUndefined()
  })
})
