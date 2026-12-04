import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { TerminalAgent } from '../../../../../shared/agent-status/identity/terminal-agent'

// Why (fork): Claude Code wrappers (kimi/minimax/zai run `exec -a <name> claude`) self-report
// agentType 'claude' through the hook, so Activity buckets them all under Claude. The
// process-table foreground read knows the real wrapper name; prefer it over the generic base.
export function effectiveActivityAgentType(
  hookAgentType: AgentType | undefined,
  foregroundAgent: TerminalAgent | null | undefined
): AgentType {
  if (
    foregroundAgent &&
    foregroundAgent !== hookAgentType &&
    (hookAgentType === undefined || hookAgentType === 'claude')
  ) {
    return foregroundAgent
  }
  return hookAgentType ?? 'unknown'
}
