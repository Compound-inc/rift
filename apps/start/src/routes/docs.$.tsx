import { createFileRoute } from '@tanstack/react-router'
import { DocsRoutePage } from '@/components/docs/docs-route-page'
import { docsClientLoader } from '@/components/docs/docs-client-loader'
import { getDocsPage } from '@/lib/docs/docs.functions'
import { DEFAULT_DOCS_LOCALE } from '@/lib/docs/i18n'
import { buildPageMetadata } from '@/lib/frontend/metadata/metadata.functions'

function buildDocsHead(
  loaderData: Awaited<ReturnType<typeof getDocsPage>> | undefined,
) {
  return {
    meta: buildPageMetadata({
      title: loaderData?.pageTitle ?? 'Docs',
      description:
        loaderData?.pageDescription ??
        'Learn how to use Rift, self-host it, and contribute to the app.',
    }),
    links:
      loaderData?.alternates.map((entry) => ({
        rel: 'alternate' as const,
        hrefLang: entry.locale,
        href: entry.href,
      })) ?? [],
  }
}

export const Route = createFileRoute('/docs/$')({
  loader: async ({ params }) => {
    const p = params as Record<string, string>
    const slugs = (p._splat ?? '').split('/').filter(Boolean)
    const data = await getDocsPage({
      data: {
        locale: DEFAULT_DOCS_LOCALE,
        slugs,
      },
    })

    await docsClientLoader.preload(data.path)

    return data
  },
  head: ({ loaderData }) => buildDocsHead(loaderData),
  component: DocsSplatRouteComponent,
})

function DocsSplatRouteComponent() {
  return <DocsRoutePage data={Route.useLoaderData()} />
}
