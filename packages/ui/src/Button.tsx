import type { ComponentProps } from 'react'

export type ButtonProps = ComponentProps<'button'> & { busy?: boolean }

/** Only explicit submit actions can write from a form. */
export function Button({ type = 'button', busy, disabled, ...props }: ButtonProps) {
  return <button type={type} disabled={busy || disabled} aria-busy={busy} {...props} />
}
