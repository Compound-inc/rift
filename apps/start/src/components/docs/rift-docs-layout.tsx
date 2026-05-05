import type { ReactNode } from 'react'
import { useRouter } from '@tanstack/react-router'
import { RootProvider } from 'fumadocs-ui/provider/tanstack'
import { DocsLayout } from 'fumadocs-ui/layouts/docs'
import { useFumadocsLoader } from 'fumadocs-core/source/client'
import { baseOptions } from '@/lib/docs/layout.shared'
import {
  buildDocsPath,
  docsI18nUI,
  getDocsDirection,
  isDocsLocale,
} from '@/lib/docs/i18n'
import type { DocsLocale } from '@/lib/docs/i18n'

type SerializedDocsTreeData = {
  locale: DocsLocale
  pageTree: unknown
  slugs: readonly string[]
}

/**
 * Rift-specific wrapper around Fumadocs' docs layout.
 *
 * RootProvider is scoped to the docs surface so the rest of the application
 * keeps its existing providers, while docs still receive Fumadocs search, i18n,
 * and layout context.
 */
export function RiftDocsLayout({
  data,
  children,
}: {
  data: SerializedDocsTreeData
  children: ReactNode
}) {
  const { pageTree } = useFumadocsLoader(data)
  const router = useRouter()
  const i18n = docsI18nUI.provider(data.locale)

  return (
    <div className="rift-docs-theme scrollbar-app min-h-screen bg-surface-base">
      <RootProvider
        dir={getDocsDirection(data.locale)}
        theme={{ enabled: false }}
        search={{
          enabled: true,
          options: {
            type: 'fetch',
            api: '/api/docs/search',
          },
        }}
        i18n={{
          ...i18n,
          onLocaleChange(nextLocale) {
            if (!isDocsLocale(nextLocale)) return

            void router.navigate({
              to: buildDocsPath(data.slugs, nextLocale),
            })
          },
        }}
      >
        <DocsLayout
          {...baseOptions(data.locale)}
          tree={pageTree}
          sidebar={{
            collapsible: true,
          }}
        >
          {children}
        </DocsLayout>
      </RootProvider>
    </div>
  )
}
