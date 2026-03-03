import * as React from "react"
import { Input as InputPrimitive } from "@base-ui/react/input"

import { cn } from "@rift/utils"

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <InputPrimitive
      type={type}
      data-slot="input"
      className={cn(
        "h-9 rounded-lg border border-border-default bg-bg-default px-3 py-2 text-base text-content-emphasis transition-colors file:h-6 file:text-sm file:font-medium focus-visible:border-content-subtle focus-visible:ring-3 focus-visible:ring-content-subtle/50 aria-invalid:border-content-error aria-invalid:ring-3 aria-invalid:ring-content-error/20 disabled:bg-bg-subtle disabled:opacity-50 md:text-sm file:text-content-emphasis placeholder:text-content-muted w-full min-w-0 outline-none file:inline-flex file:border-0 file:bg-transparent disabled:pointer-events-none disabled:cursor-not-allowed dark:bg-bg-subtle dark:disabled:bg-bg-muted",
        className
      )}
      {...props}
    />
  )
}

export { Input }
