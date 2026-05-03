import { createElement } from 'react'
import { icons } from 'lucide-react'
import { loader } from 'fumadocs-core/source'
import { docs } from 'collections/server'
import { buildDocsPath, docsI18n, type DocsLocale } from './i18n'

/**
 * Server-side content index for the public `/docs` surface.
 *
 * The custom URL mapper keeps localized docs self-contained under `/docs`
 * without forcing the rest of the application to adopt locale-prefixed URLs.
 */
export const docsSource = loader({
  source: docs.toFumadocsSource(),
  i18n: docsI18n,
  url(slugs, locale) {
    return buildDocsPath(slugs, (locale as DocsLocale | undefined) ?? undefined)
  },
  icon(iconName) {
    if (!iconName) {
      return undefined
    }

    if (iconName in icons) {
      return createElement(icons[iconName as keyof typeof icons])
    }

    return undefined
  },
})
