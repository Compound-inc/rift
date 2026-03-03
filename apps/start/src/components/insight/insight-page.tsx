'use client'

import { ContentPage } from '@/components/layout'
import { InsightOverviewChart, InsightRequestTables } from './overview'

export function InsightPage() {
  return (
    <ContentPage
      title="Insight"
      description="Analytics de actividad academica e inteligencia artificial por carrera, semestre, tema y subtema."
    >
      <InsightOverviewChart />
      <InsightRequestTables />
    </ContentPage>
  )
}
