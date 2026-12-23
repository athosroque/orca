# Mapa do Código do Fork Orca (`athosroque/orca`)

Recorte exclusivo do fork sobre `stablyai/orca` (base `main`, release atual `1.4.315`).
Este arquivo é exclusivo do fork para evitar conflito no sync com o upstream; não mapeia o monorepo inteiro.
Escopo: PRs próprios `#2` a `#9` e os pontos de entrada de CLI/RPC usados pelo fluxo do fork.

## 1. Módulos e arquivos tocados pelos PRs próprios (`#2`–`#9`)

### PR `#2`, `#3` e `#4` — modelo, esforço e `effortSource` no CLI/RPC de chats
- `src/cli/specs/agent-conversations.ts` — notas do CLI `orca agent list/show --json`; campos `model`, `effort`, `effortSource`.
- `src/cli/specs/bot.ts` — notas do CLI `orca bot chats --json`; campos `effort` e `effortSource`.
- `src/shared/agent-conversations/agent-conversation-contracts.ts` — tipos `AgentConversationRow`, `AgentShowResult` e `AgentConversationEffortSource` (`reported`, `default`, `saved`).
- `src/shared/bots/bot-chat-row.ts` — tipo `BotChatRow` com `model`, `effort` e `effortSource`.
- `src/main/runtime/agent-conversations/agent-conversation-model.ts` — resolução de modelo/effort: `chatModelFrom`, `chatEffortFrom`, `savedChatEffortSource`, `resolveChatEffort`, `readLiveChatModelAndEffort`, `readChatModelAndEffort`, `readChatModel`, `terminalAgentModel`, `attachAgentConversationModels`.
- `src/main/runtime/agent-conversations/agent-conversation-list.ts` — projeção da listagem: `projectAgentConversationList`, `agentConversationPlaces`.
- `src/main/native-chat/agent-session-wire/host/structured-agent-session-live-model.ts` — leitura ao vivo: `readStructuredAgentSessionLiveModelEffort`, `readStructuredAgentSessionLiveModel`.
- `src/main/native-chat/agent-session-wire/host/structured-agent-session-conversation-reads.ts` — leituras ao vivo do host de sessão estruturada.
- `src/main/runtime/rpc/methods/agent-conversations/agent-conversation-methods.ts` — métodos RPC `AGENT_CONVERSATION_METHODS` (`agent.list`, `agent.show`, etc.).
- `src/main/runtime/rpc/methods/bots-chats.ts` — enriquecimento das linhas com `readChatModel`; `BOT_CHATS_METHODS`, `readBotChats`, `botChatRecordRow`.
- `src/main/opencode/model-launch/opencode-config-model-efforts.ts` — `readOpenCodeConfigModelEfforts` e `readOpenCodeConfigDefaultEfforts` (variante `default`/sentinel resolvida pelo config do OpenCode).
- `mobile/src/bots/host-bots-operations.ts` — transporte dos campos para o app mobile.
- Fallback de modelo confirmado: `currentModelId` ao vivo, depois `options.model` salvo, depois `null`; agente de terminal usa o modelo reportado pelo hook.
- Fontes de effort confirmadas: `reported` do agente em execução, `default` resolvido pelo config do OpenCode e `saved` das opções salvas; agentes de terminal reportam `effort` e `effortSource` nulos.
- Testes dos PRs `#2`–`#4`: `src/main/runtime/agent-conversations/agent-conversation-model.test.ts`, `src/main/runtime/rpc/methods/agent-conversations/agent-conversation-model-rpc.test.ts`, `src/main/runtime/rpc/methods/bots-chats-model.test.ts`, `src/main/native-chat/agent-session-wire/host/structured-agent-session-live-model.test.ts`, `src/main/acp/options/acp-live-options-effort.test.ts`, `src/main/opencode/model-launch/opencode-config-model-efforts.test.ts`, `mobile/src/bots/bot-chat-row-schema.test.ts` e `mobile/src/session/native-chat/composer/menus/use-mobile-native-chat-mention-bot-menu.test.ts`.

### PR `#5` — aba do plugin preservada na right-sidebar
- `src/renderer/src/components/right-sidebar/RightSidebar.tsx` — mantém a aba publicada enquanto `creatingWorktree` via `rightSidebarEffectiveTab`/`publishedEffectiveTab`.
- `src/renderer/src/components/right-sidebar/activity-bar/right-sidebar-effective-tab.ts` — `resolveRightSidebarEffectiveTab` prioriza aba de plugin (`isPluginPanelTabKey`) quando visível, antes de `rememberedFolderTab`.
- Teste: `src/renderer/src/components/right-sidebar/activity-bar/use-right-sidebar-tab-routing.test.tsx`.

### PR `#6` — sync com o upstream `v1.4.315`
- Merge commit `34717b7` (`Sync main with upstream release v1.4.315, preserving fork fixes`), integrando `3b08a29` (`Merge upstream release v1.4.315 into fork main`) e preservando os patches `#2`–`#5` e `#7`–`#8`; não introduz arquivo próprio novo.

### PR `#7` e `#8` — foco no chat estruturado ao ativar worktree
- `src/renderer/src/lib/workspace/activation/structured-chat-activation-surface.ts` — `structuredChatTabForWorktreeActivation`, `orderedChatTabs`, `activeStructuredChatTab`; usa `chatPaneKey` e `isFreshNonDoneAgentStatus`.
- `src/renderer/src/lib/workspace/activation/worktree-activation.ts` — `activateAndRevealWorktreeWithOutcome`, opção `preferredActiveUnifiedTabId` e `activateStructuredAgentSessionTab`.
- `src/renderer/src/lib/workspace/activation/worktree-activation-visit.ts` — `buildActivationStateTransition` aceita `preferredActiveUnifiedTabId`.
- Teste: `src/renderer/src/lib/workspace/activation/structured-chat-worktree-activation.test.ts`.
- PR `#7` faz a worktree ativar já no chat estruturado ativo (`preferredActiveUnifiedTabId`), em vez de semear um shell.
- PR `#8` promove o chat estruturado em execução (`isFreshNonDoneAgentStatus`) mesmo quando existem terminais de setup na worktree.

### PR `#9` — reaplicação dos patches do fork no Windows
- `scripts/reaplicar-fork-orca.ps1` — script PowerShell 5.1: detecta versão instalada, resolve tag oficial, cria worktree temporária, aplica `$PatchStack` (`#2`–`#5`, `#7`–`#8`), roda `$FocusedTests`, compila com `pnpm build:win`, faz backup/swap de `app.asar` e `app.asar.unpacked` com SHA256 e rollback, e executa smoke; parâmetros `-DryRun`, `-TargetVersion`, `-SkipTests`, `-RestoreLatestBackup`, `-PushFork`.
- `scripts/README-fork-update.md` — documentação do uso, parâmetros, backups e códigos de saída do script.
- Conflito de patch no script exibe PR/commit e arquivos, deixa o Orca instalado intacto e remove a worktree temporária.
- Backups datados de `app.asar` e `app.asar.unpacked` ficam em `C:\Users\athos\AppData\Local\Programs\orca\resources` e não são apagados pelo script.

## 2. Pontos de entrada de CLI/RPC usados com frequência

- **Bots:** CLI `src/cli/specs/bot.ts`, `src/cli/bots/bot.ts` (`BOT_HANDLERS`, `callBots`), `src/cli/bots/bot-handler-groups.ts` (`BOT_HANDLER_GROUPS`); RPC `src/main/runtime/rpc/methods/bot-rpc-methods.ts` (`BOT_RPC_METHODS`), `bots.ts` (`BOT_METHODS`), `bots-chats.ts` (`BOT_CHATS_METHODS`, `readBotChats`); controlador `src/main/bots/bot-controller.ts` (`BotController`); registro em `src/main/runtime/rpc/methods/rpc-method-registry.ts`.
- **Itens de bot (`bot item`):** CLI `src/cli/specs/bot-items.ts`, `src/cli/bots/bot-items.ts` (`BOT_ITEM_HANDLERS`); RPC `src/main/runtime/rpc/methods/bots-items.ts` (`BOT_ITEMS_METHODS`), `bots-items-write-methods.ts` (`BOT_ITEMS_WRITE_METHODS` = `ADD`, `SET`, `COMMENT`, `DONE`, `CANCEL`, `LINK`), `bots-items-owner-methods.ts` (`BOT_ITEMS_OWNER_METHODS`), `bots-items-caller.ts`; guardas em `src/main/bots/bot-items-tables.ts` (`assertBotItemOwnerWrite`), `bot-item-close-guard.ts` (`assertBotItemCloseAllowed`), `bot-of-caller.ts` (`botOfCaller`).
- **Sessões/agents:** CLI `src/cli/specs/agent-conversations.ts`, `src/cli/agents/agent-conversations.ts` (`AGENT_CONVERSATION_HANDLERS`); RPC `src/main/runtime/rpc/methods/agent-conversations/agent-conversation-methods.ts` (`AGENT_CONVERSATION_METHODS`), `agent-conversation-list.ts`, `agent-conversation-model.ts`; sessões estruturadas em `src/main/runtime/rpc/methods/structured-sessions/structured-agent-session.ts` (`STRUCTURED_AGENT_SESSION_METHODS`, métodos `agentSession.*`) e `src/main/runtime/agent-session/records/` (stores de registros).
- **Worktrees:** CLI `src/cli/specs/worktree-set.ts`, `src/cli/specs/worktree-create.ts`, `src/cli/workspaces/worktree.ts` (`WORKTREE_HANDLERS`), `src/cli/workspaces/worktree-handler-groups.ts`; RPC `src/main/runtime/rpc/methods/workspaces/worktree.ts` (`WORKTREE_METHODS`), `worktree-set-method.ts` (`WORKTREE_SET_METHOD`), `worktree-show-method.ts` (`WORKTREE_SHOW_METHOD`); ativação no renderer em `src/renderer/src/lib/workspace/activation/worktree-activation.ts`.
- **Plugin host:** CLI `src/cli/specs/plugin.ts`, `src/cli/plugins/plugin-runtime.ts` (`PLUGIN_RUNTIME_HANDLERS`); RPC `src/main/runtime/rpc/methods/plugins/plugins.ts` (`PLUGIN_METHODS`, `requirePluginService`, `listPluginsForRpc`), `plugin-list-rpc.ts`, `plugin-view.ts`; host `src/main/plugins/plugin-service.ts` (`PluginService`), `src/main/plugins/workers/plugin-host-entry.ts` (entrada `ELECTRON_RUN_AS_NODE`), `plugin-worker-manager.ts` (`PluginWorkerManager`); protocolo `src/shared/plugins/workers/plugin-host-protocol.ts` (`PLUGIN_HOST_STRUCTURED_IPC_ENV`, `WORKER_EVENTS`, `WORKER_METHODS`).
- **Despacho e registro:** CLI em `src/cli/cli-main.ts` com specs em `src/cli/specs/index.ts`; RPC agregado em `src/main/runtime/rpc/methods/rpc-method-registry.ts` (`CORE_RPC_METHODS`, `BOT_RPC_METHODS` e grupos de serviço).

## 3. Limitações factuais e regras operacionais do fork

- `orca bot item set`, `done` e `cancel` são restritos ao bot dono: só a sessão/chat de um bot do próprio host escreve itens (`bots-items-caller.ts`, mensagem `ONLY_BOT_CHATS`; guarda `assertBotItemOwnerWrite`). O owner humano altera itens pelo Orca.
- Validação de Electron sempre em dev isolado antes do merge; nunca caçar CDP no app instalado. Depois do swap, checar apenas versão e hash (`orca.exe --version`) ou usar `orca computer` no máximo 2 tentativas / 3 min.
- `docs/FORK_CODEBASE_MAP.md` é arquivo exclusivo do fork para evitar conflito no sync com `stablyai/orca`.
- No PowerShell, sempre chamar `& "C:\Users\athos\AppData\Local\Programs\orca\resources\bin\orca.exe"` em vez de depender de `orca` no PATH.
- Reaplicação/sync usa worktree temporária e branch `athosroque/sync-upstream-v<versao>`; nunca faz push sem `-PushFork`; worktrees de outros itens em andamento ou no backlog devem ser preservadas.
- O script termina sem alterar o Orca instalado quando a tag oficial não é encontrada, há conflito/manifesto ou os testes falham.
- Se algo precisar rodar no Xeon, respeitar o limite de memória de 8,8 GiB.

## 4. Comandos de typecheck, testes, lint e sync no Windows

- **Typecheck:** `pnpm tc:node`, `pnpm tc:web`, `pnpm tc:cli` ou `pnpm tc`; nunca rodar `tsc` puro.
- **Testes:** `pnpm test <arquivo> --maxWorkers=2`, `pnpm test:node`, `pnpm test:changed`; suíte completa via `pnpm test` (`config/vitest.config.ts`). Antes de push, `pnpm check:changed` uma vez e nunca usar `--no-verify`.
- **Lint/format:** `pnpm lint`, `pnpm format` (`oxfmt --write .`), `oxlint`/`oxfmt` nos arquivos tocados; fronteiras de import com `pnpm check:import-boundaries` (`bun`).
- **Foco/execução:** nunca roubar foco do desktop; testes e apps lançados por agente usam `ORCA_BACKGROUND_LAUNCH=1`.
- **Sync/reaplicação (PowerShell):**
  - Normal: `powershell.exe -NoProfile -ExecutionPolicy Bypass -File "C:\Users\athos\src\orca\scripts\reaplicar-fork-orca.ps1"`.
  - Simulação segura: mesmo comando com `-DryRun`.
  - Restaurar backup mais recente: mesmo comando com `-RestoreLatestBackup` (fechar o Orca antes).
  - Opcionais: `-TargetVersion 1.4.316`, `-SkipTests`, `-PushFork`.
  - Smoke do script: `& "...\orca.exe" --version` e `orca.exe bot chats --bot Orca-Dev --json`; backups ficam em `resources` e códigos de saída vão de `0` a `8`.
  - Códigos de saída do script: `0` sucesso; `1` cancelado/falha geral; `2` ambiente/parâmetros; `3` tag não encontrada; `4` conflito/manifesto; `5` testes/dependências; `6` build/smoke; `7` swap/smoke pós-swap; `8` push.
- Referência do fluxo: `scripts/README-fork-update.md`.
