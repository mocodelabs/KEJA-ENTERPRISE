'use client'

import { useActionState, useEffect } from 'react'
import { toast } from 'sonner'
import { Button, type ButtonProps } from '@/components/ui/button'
import type { AdminActionState } from '@/lib/actions/platformAdmin'

/**
 * A form that runs one admin server action and reports the result as a toast. `children` are the
 * inputs (hidden ids, a reference field, a date…); `confirmText` adds a browser confirmation first.
 */
export function ActionForm({
  action,
  children,
  submitLabel,
  pendingLabel = 'Working…',
  confirmText,
  variant = 'outline',
  size = 'sm',
  className,
}: {
  action: (prev: AdminActionState, formData: FormData) => Promise<AdminActionState>
  children?: React.ReactNode
  submitLabel: React.ReactNode
  pendingLabel?: string
  confirmText?: string
  variant?: ButtonProps['variant']
  size?: ButtonProps['size']
  className?: string
}) {
  const [state, formAction, pending] = useActionState(action, null)

  useEffect(() => {
    if (state?.error) toast.error(state.error)
    else if (state?.message) toast.success(state.message)
  }, [state])

  return (
    <form
      action={formAction}
      className={className ?? 'flex flex-wrap items-center gap-2'}
      onSubmit={(event) => {
        if (confirmText && !confirm(confirmText)) event.preventDefault()
      }}
    >
      {children}
      <Button type="submit" variant={variant} size={size} disabled={pending}>
        {pending ? pendingLabel : submitLabel}
      </Button>
    </form>
  )
}
