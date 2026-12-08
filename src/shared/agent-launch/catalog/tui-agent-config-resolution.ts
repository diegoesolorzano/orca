import type { TuiAgentConfig, TuiAgentConfigSource } from './tui-agent-config-types'

// Fork: split out of tui-agent-config.ts so the fork's wrapper import keeps it under max-lines.
export function resolveTuiAgentConfig(source: TuiAgentConfigSource): TuiAgentConfig {
  return {
    ...source,
    launchCmd: source.launchCmd ?? source.detectCmd,
    expectedProcess: source.expectedProcess ?? source.detectCmd
  }
}
