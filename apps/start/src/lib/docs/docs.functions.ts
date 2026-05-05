import { notFound } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { docsSource } from './source'
import {
  buildDocsAlternates,
  buildDocsPath,
  DEFAULT_DOCS_LOCALE,
  DOCS_LOCALES,
} from './i18n'
import type { DocsLocale } from './i18n'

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
    const requestedPage = docsSource.getPage(data.slugs, data.locale)
    // Translated page trees may exist before every MDX file is localized.
    // Falling back keeps language switching usable while preserving localized
    // chrome, navigation, direction, and canonical alternate URLs.
    const page =
      requestedPage ??
      (data.locale === DEFAULT_DOCS_LOCALE
        ? undefined
        : docsSource.getPage(data.slugs, DEFAULT_DOCS_LOCALE))

    if (!page) {
      throw notFound()
    }

    const slugs = requestedPage?.slugs ?? data.slugs

    return {
      locale: data.locale,
      path: page.path,
      pageTitle: page.data.title ?? 'Docs',
      pageDescription: page.data.description ?? DEFAULT_DOCS_DESCRIPTION,
      pageUrl: buildDocsPath(slugs, data.locale),
      slugs,
      alternates: [
        {
          locale: 'x-default' as const,
          href: buildDocsPath(slugs, DEFAULT_DOCS_LOCALE),
        },
        ...buildDocsAlternates(slugs),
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
