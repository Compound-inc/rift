import { notFound } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { docsSource } from './source'
import {
  buildDocsAlternates,
  buildDocsPath,
  DEFAULT_DOCS_LOCALE,
  DOCS_LOCALES,
  type DocsLocale,
} from './i18n'

const DocsPageRequestSchema = z.object({
  locale: z.enum(DOCS_LOCALES),
  slugs: z.array(z.string()).default([]),
})

const DEFAULT_DOCS_DESCRIPTION =
  'Learn how to use Rift, self-host it, and contribute to the app.'

/**
 * Route-facing docs loader.
 *
 * It resolves the requested page, serializes the page tree for non-RSC route
 * components, and exposes locale-aware alternate URLs for SEO metadata.
 */
export const getDocsPage = createServerFn({ method: 'GET' })
  .inputValidator((input: unknown) => DocsPageRequestSchema.parse(input))
  .handler(async ({ data }) => {
    const page = docsSource.getPage(data.slugs, data.locale)

    if (!page) {
      throw notFound()
    }

    return {
      locale: data.locale,
      path: page.path,
      pageTitle: page.data.title ?? 'Docs',
      pageDescription: page.data.description ?? DEFAULT_DOCS_DESCRIPTION,
      pageUrl: page.url,
      slugs: page.slugs,
      alternates: [
        {
          locale: 'x-default' as const,
          href: buildDocsPath(page.slugs, DEFAULT_DOCS_LOCALE),
        },
        ...buildDocsAlternates(page.slugs),
      ],
      pageTree: await docsSource.serializePageTree(
        docsSource.getPageTree(data.locale),
      ),
    }
  })

export type DocsPageLoaderData = Awaited<ReturnType<typeof getDocsPage>>

export function normalizeDocsLocale(locale: string): DocsLocale | null {
  return DOCS_LOCALES.find((value) => value === locale) ?? null
}
