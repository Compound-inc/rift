'use client'

import { ArrowLeft } from 'lucide-react'
import { Button } from '@rift/ui/button'
import type { ActivityCustomer } from './activity-table-data'
import {
  createConversationForActivity,
  type ActivityConversationMessage,
} from './activity-conversation-data'
import { getActivityDerivedSignals } from './activity-row-signals'

function formatDate(value: Date) {
  return new Intl.DateTimeFormat('es-MX', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(value)
}

function MessageBubble({ message }: { message: ActivityConversationMessage }) {
  if (message.role === 'user') {
    return (
      <div className="group flex w-full items-end justify-end gap-2 pt-8 pb-1 is-user">
        <div className="flex max-w-[80%] flex-col items-end gap-2">
          <div
            dir="auto"
            className="relative flex min-h-7 w-fit max-w-full self-end flex-col gap-3 overflow-hidden rounded-3xl rounded-br-lg border border-border-default bg-bg-subtle px-4 py-1.5 text-md"
          >
            <div className="whitespace-pre-wrap break-words text-md leading-7">
              {message.text}
            </div>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="group flex w-full items-end gap-2 py-1 is-assistant">
      <div
        dir="auto"
        className="flex w-full flex-col gap-3 overflow-hidden text-content-emphasis leading-[21px]"
      >
        <div className="whitespace-pre-wrap break-words text-md leading-7">
          {message.text}
        </div>
      </div>
    </div>
  )
}

/**
 * Read-only conversation preview for activity records.
 * Layout intentionally mirrors the chat thread page but removes the composer.
 */
export function ActivityConversationView({
  row,
  onBack,
}: {
  row: ActivityCustomer
  onBack: () => void
}) {
  const messages = createConversationForActivity(row)
  const signals = getActivityDerivedSignals(row)

  return (
    <div className="relative flex min-h-full flex-1 flex-col overflow-visible">
      <div className="px-4 pb-3 pt-1">
        <div className="mx-auto flex w-full max-w-2xl items-center justify-between">
          <Button type="button" variant="ghost" className="gap-2" onClick={onBack}>
            <ArrowLeft className="size-4" />
            Go back
          </Button>
          <div className="text-right text-xs text-content-muted">
            <p>{row.tema} / {row.subtema}</p>
            <p>{row.carrera} - Semestre {row.semestre} - {formatDate(row.fecha)}</p>
            <p>Emocion: {signals.emotion} - Dificultad: {signals.difficulty}</p>
          </div>
        </div>
      </div>

      <div
        className="flex-1 min-h-0 overflow-y-auto px-4"
        style={{ scrollbarGutter: 'stable' }}
      >
        <div
          className="flex w-full flex-col"
          role="log"
          aria-live="polite"
          aria-label="Activity mock conversation"
        >
          {messages.map((message) => (
            <div key={message.id} className="mx-auto w-full max-w-2xl">
              <MessageBubble message={message} />
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
