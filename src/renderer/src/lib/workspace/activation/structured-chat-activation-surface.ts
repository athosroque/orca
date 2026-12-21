import type { Tab, TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { isFreshNonDoneAgentStatus } from '../../../../../shared/agent-status/contracts/agent-status-freshness'
import type { AppState } from '@/store/types'

type StructuredChatActivationState = Pick<
  AppState,
  | 'activeBrowserTabIdByWorktree'
  | 'activeFileIdByWorktree'
  | 'activeGroupIdByWorktree'
  | 'activeTabIdByWorktree'
  | 'activeTabTypeByWorktree'
  | 'agentStatusByPaneKey'
  | 'everActivatedWorktreeIds'
  | 'groupsByWorktree'
  | 'unifiedTabsByWorktree'
>

function activeGroupFor(
  state: StructuredChatActivationState,
  worktreeId: string
): TabGroup | undefined {
  const groups = state.groupsByWorktree[worktreeId] ?? []
  const activeGroupId = state.activeGroupIdByWorktree[worktreeId]
  return (
    (activeGroupId ? groups.find((group) => group.id === activeGroupId) : undefined) ?? groups[0]
  )
}

function hasRememberedSurface(state: StructuredChatActivationState, worktreeId: string): boolean {
  return (
    state.everActivatedWorktreeIds.has(worktreeId) ||
    state.activeTabIdByWorktree[worktreeId] != null ||
    state.activeTabTypeByWorktree[worktreeId] != null ||
    state.activeFileIdByWorktree[worktreeId] != null ||
    state.activeBrowserTabIdByWorktree[worktreeId] != null
  )
}

function orderedChatTabs(state: StructuredChatActivationState, worktreeId: string): Tab[] {
  const tabs = state.unifiedTabsByWorktree[worktreeId] ?? []
  const group = activeGroupFor(state, worktreeId)
  const ordered = group
    ? group.tabOrder.flatMap((tabId) => tabs.find((tab) => tab.id === tabId) ?? [])
    : tabs
  const seen = new Set(ordered.map((tab) => tab.id))
  return [...ordered, ...tabs.filter((tab) => !seen.has(tab.id))].filter(
    (tab) => tab.contentType === 'agent-session'
  )
}

function activeStructuredChatTab(
  state: StructuredChatActivationState,
  worktreeId: string,
  chatTabs: readonly Tab[]
): Tab | null {
  const active = chatTabs.filter((tab) =>
    isFreshNonDoneAgentStatus(state.agentStatusByPaneKey.get(chatPaneKey(tab.entityId)))
  )
  if (active.length === 0) {
    return null
  }
  const selectedTabId =
    activeGroupFor(state, worktreeId)?.activeTabId ?? state.activeTabIdByWorktree[worktreeId]
  const selected = active.find((tab) => tab.id === selectedTabId)
  if (selected) {
    return selected
  }
  const updatedAt = (tab: Tab): number =>
    state.agentStatusByPaneKey.get(chatPaneKey(tab.entityId))?.updatedAt ?? 0
  return (
    [...active].sort(
      (left, right) =>
        (right.lastFocusedAt ?? 0) - (left.lastFocusedAt ?? 0) || updatedAt(right) - updatedAt(left)
    )[0] ?? null
  )
}

/** A running structured chat is its worktree's opening surface even beside setup shells; an untouched chat worktree opens without a seeded shell. */
export function structuredChatTabForWorktreeActivation(
  state: StructuredChatActivationState,
  worktreeId: string
): Tab | null {
  const chats = orderedChatTabs(state, worktreeId)
  if (chats.length === 0) {
    return null
  }
  const activeChat = activeStructuredChatTab(state, worktreeId, chats)
  if (activeChat) {
    return activeChat
  }
  if (hasRememberedSurface(state, worktreeId)) {
    return null
  }
  const tabs = state.unifiedTabsByWorktree[worktreeId] ?? []
  if ((state.groupsByWorktree[worktreeId]?.length ?? 0) > 1) {
    return null
  }
  if (
    tabs.some((tab) => tab.contentType !== 'terminal' && tab.contentType !== 'agent-session') ||
    tabs.some((tab) => tab.lastFocusedAt !== undefined)
  ) {
    return null
  }
  const terminals = tabs.filter((tab) => tab.contentType === 'terminal')
  if (
    terminals.length > 1 ||
    terminals.some((tab) => tab.customLabel != null || tab.color != null)
  ) {
    return null
  }
  const group = activeGroupFor(state, worktreeId)
  const activeTab = group?.activeTabId
    ? tabs.find((tab) => tab.id === group.activeTabId)
    : undefined
  if (activeTab && activeTab.contentType !== 'terminal') {
    return null
  }
  return chats[0] ?? null
}
