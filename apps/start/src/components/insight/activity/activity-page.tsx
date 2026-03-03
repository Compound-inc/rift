'use client'

import { useState } from 'react'
import { ContentPage } from '@/components/layout'
import { ActivityCustomersTable } from './activity-customers-table'

/**
 * Activity section entry page for Insight.
 * Keeps route-level concerns minimal and renders the reusable table block.
 */
export function ActivityPage() {
  const [isPreviewOpen, setIsPreviewOpen] = useState(false)

  return (
    <ContentPage
      title={isPreviewOpen ? undefined : 'Activity'}
      description={
        isPreviewOpen
          ? undefined
          : 'Actividad academica en preguntas al AI por carrera, semestre, tema y subtema.'
      }
    >
      <ActivityCustomersTable onPreviewChange={setIsPreviewOpen} />
    </ContentPage>
  )
}
