import { createFileRoute, redirect } from '@tanstack/react-router'
import { DocsRoutePage } from '@/components/docs/docs-route-page'
import { docsClientLoader } from '@/components/docs/docs-client-loader'
import { getDocsPage, normalizeDocsLocale } from '@/lib/docs/docs.functions'
import { DEFAULT_DOCS_LOCALE, buildDocsPath } from '@/lib/docs/i18n'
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

export const Route = createFileRoute('/docs/$lang/$')({
  loader: async ({ params }) => {
    const p = params as Record<string, string>
    const locale = normalizeDocsLocale(p.lang)
    const slugs = (p._splat ?? p['*'] ?? '').split('/').filter(Boolean)

    if (locale === DEFAULT_DOCS_LOCALE) {
      throw redirect({ to: buildDocsPath(slugs) })
    }

    const resolvedLocale = locale ?? DEFAULT_DOCS_LOCALE
    const resolvedSlugs = locale ? slugs : [p.lang, ...slugs]

    const data = await getDocsPage({
      data: {
        locale: resolvedLocale,
        slugs: resolvedSlugs,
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
