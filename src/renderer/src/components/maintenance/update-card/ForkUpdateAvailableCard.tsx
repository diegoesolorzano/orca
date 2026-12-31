import { X } from 'lucide-react'
import { Button } from '../../ui/button'
import { translate } from '@/i18n/i18n'

function ForkUpdateNotice(): React.JSX.Element {
  return (
    <div className="mt-0.5 rounded-md border border-border/70 bg-muted/30 px-3 py-2">
      <p className="text-xs leading-relaxed text-muted-foreground">
        Fork build: in-app updates are disabled — installing the official release would drop the
        local patches. Update by merging upstream and rebuilding (<code>orca-fork-update</code>).
      </p>
    </div>
  )
}

// Why (fork): its own component instead of reshaping the upstream install card
// (Update button, "ready" copy) — rewriting that in place conflicted on every
// merge. This one only notifies; there is no install path.
export function ForkUpdateAvailableCard({
  version,
  releaseUrl,
  onClose
}: {
  version: string
  releaseUrl?: string
  onClose: () => void
}): React.JSX.Element {
  return (
    <div className="flex flex-col gap-2.5 p-3.5">
      <div className="flex items-start justify-between gap-2">
        <h3 className="text-sm font-semibold">
          {translate('auto.components.UpdateCard.9abc59f814', 'Update Available')}
        </h3>
        <Button
          variant="ghost"
          size="icon"
          className="size-7 shrink-0 min-w-[44px] min-h-[44px] -m-2"
          onClick={onClose}
          aria-label={translate('auto.components.UpdateCard.318d3b4bc7', 'Dismiss update')}
        >
          <X className="size-3.5" />
        </Button>
      </div>

      <p className="text-sm text-muted-foreground">
        {translate(
          'fork.components.UpdateCard.available',
          'Orca v{{value0}} is available upstream.',
          { value0: version }
        )}
      </p>

      {releaseUrl && (
        <button
          className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground self-start"
          onClick={() => void window.api.shell.openUrl(releaseUrl)}
        >
          {translate('auto.components.UpdateCard.44324ef542', 'Release notes')}
        </button>
      )}

      <ForkUpdateNotice />
    </div>
  )
}
