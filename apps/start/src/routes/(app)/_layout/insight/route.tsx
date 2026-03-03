import { Outlet, createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/(app)/_layout/insight')({
  component: InsightRoute,
})

function InsightRoute() {
  return (
    <div className="min-h-full flex flex-col">
      <Outlet />
    </div>
  )
}
