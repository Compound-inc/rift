import { defineI18n } from 'fumadocs-core/i18n'
import { defineI18nUI } from 'fumadocs-ui/i18n'

export const DOCS_ROUTE_PREFIX = '/docs' as const
export const DOCS_LOCALES = ['en', 'es', 'he'] as const
export const DEFAULT_DOCS_LOCALE = 'en' as const

export type DocsLocale = (typeof DOCS_LOCALES)[number]

/**
 * Fumadocs manages its own locale-aware navigation independently from the rest
 * of the app. We keep locale prefixes scoped to `/docs` so the product router
 * does not have to adopt path-based i18n globally.
 */
export const docsI18n = defineI18n({
  defaultLanguage: DEFAULT_DOCS_LOCALE,
  languages: DOCS_LOCALES,
  hideLocale: 'default-locale',
  parser: 'dot',
})

export const docsI18nUI = defineI18nUI(docsI18n, {
  en: {
    displayName: 'English',
    search: 'Search the docs',
  },
  es: {
    displayName: 'Español',
    search: 'Buscar en la documentación',
  },
  he: {
    displayName: 'עברית',
    search: 'חיפוש בתיעוד',
  },
})

export function isDocsLocale(value: string | undefined): value is DocsLocale {
  return (
    value === 'en' ||
    value === 'es' ||
    value === 'he'
  )
}

export function getDocsDirection(locale: DocsLocale) {
  return locale === 'he' ? 'rtl' : 'ltr'
}

/**
 * Builds canonical docs paths where English stays at `/docs/*` and translated
 * pages live at `/docs/{locale}/*`.
 */
export function buildDocsPath(
  slugs: readonly string[] = [],
  locale: DocsLocale = DEFAULT_DOCS_LOCALE,
) {
  const cleaned = slugs.filter((segment) => segment.length > 0)

  if (cleaned.length === 0) {
    return locale === DEFAULT_DOCS_LOCALE
      ? DOCS_ROUTE_PREFIX
      : `${DOCS_ROUTE_PREFIX}/${locale}`
  }

  const suffix = cleaned.join('/')

  return locale === DEFAULT_DOCS_LOCALE
    ? `${DOCS_ROUTE_PREFIX}/${suffix}`
    : `${DOCS_ROUTE_PREFIX}/${locale}/${suffix}`
}

export function buildDocsAlternates(slugs: readonly string[]) {
  return DOCS_LOCALES.map((locale) => ({
    locale,
    href: buildDocsPath(slugs, locale),
  }))
}

/**
 * The root document is shared across the whole app, so docs routes need a
 * pathname-based override instead of relying on Paraglide's cookie locale.
 */
export function resolveDocsLocaleFromPathname(pathname?: string): DocsLocale | null {
  if (!pathname?.startsWith(DOCS_ROUTE_PREFIX)) {
    return null
  }

  const remainder = pathname.slice(DOCS_ROUTE_PREFIX.length).replace(/^\/+/, '')

  if (remainder.length === 0) {
    return DEFAULT_DOCS_LOCALE
  }

  const [segment] = remainder.split('/')

  if (isDocsLocale(segment) && segment !== DEFAULT_DOCS_LOCALE) {
    return segment
  }

  return DEFAULT_DOCS_LOCALE
}
