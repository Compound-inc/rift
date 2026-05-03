import { createFileRoute } from '@tanstack/react-router'
import { DocsRoutePage } from '@/components/docs/docs-route-page'
import { docsClientLoader } from '@/components/docs/docs-client-loader'
import type { DocsPageLoaderData } from '@/lib/docs/docs.functions'
import { getDocsPage } from '@/lib/docs/docs.functions'
import { DEFAULT_DOCS_LOCALE } from '@/lib/docs/i18n'
import { buildPageMetadata } from '@/lib/frontend/metadata/metadata.functions'

function buildDocsHead(loaderData: DocsPageLoaderData | undefined) {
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

export const Route = createFileRoute('/docs/')({
  loader: async ({ params }) => {
    const slugs = params.path?.split('/').filter(Boolean) ?? []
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
  component: DocsIndexRouteComponent,
})

function DocsIndexRouteComponent() {
  return <DocsRoutePage data={Route.useLoaderData()} />
}
