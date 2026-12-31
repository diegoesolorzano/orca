// Fork patch (Cmd+Q always confirms); see FORK-NOTES.md "confirmación al salir".

/** Whether an idle close still opens the confirm dialog: Cmd+Q asks; upstream quits silently. */
export function forkConfirmsIdleClose(isQuitting: boolean): boolean {
  return isQuitting
}
