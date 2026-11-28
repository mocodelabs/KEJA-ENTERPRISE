'use client'

import { useTransition } from 'react'
import { toast } from 'sonner'
import { RefreshCw } from 'lucide-react'
import { rotateWebhookSecret } from '@/lib/actions/webhookSecret'
import { Button } from '@/components/ui/button'

export function RotateSecretButton() {
  const [isPending, startTransition] = useTransition()

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={isPending}
      onClick={() => {
        if (
          !confirm(
            'Regenerate the webhook secret? The current URLs stop working immediately — you must register the new ones with Safaricom / your bank.'
          )
        ) {
          return
        }
        startTransition(async () => {
          const result = await rotateWebhookSecret()
          if (result.error) toast.error(result.error)
          else toast.success('New webhook secret generated. Update the URLs you registered.')
        })
      }}
    >
      <RefreshCw className="h-4 w-4" />
      {isPending ? 'Regenerating…' : 'Regenerate secret'}
    </Button>
  )
}
