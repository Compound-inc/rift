import { createFileRoute } from '@tanstack/react-router'
import { ActivityPage } from '@/components/insight'

export const Route = createFileRoute('/(app)/_layout/insight/activity')({
  component: ActivityRoute,
})

function ActivityRoute() {
  return <ActivityPage />
}
