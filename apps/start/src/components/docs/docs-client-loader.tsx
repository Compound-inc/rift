import browserCollections from 'collections/browser'
import {
  DocsBody,
  DocsDescription,
  DocsPage,
  DocsTitle,
} from 'fumadocs-ui/layouts/docs/page'
import { getMDXComponents } from './mdx-components'

/**
 * Client-side MDX renderer used by TanStack Start routes.
 *
 * Fumadocs recommends the browser entry for non-RSC frameworks so routes can
 * serialize lightweight identifiers from the server and lazily import the
 * compiled MDX module on the client.
 */
export const docsClientLoader = browserCollections.docs.createClientLoader({
  id: 'rift-docs',
  component({ default: MDX, frontmatter, toc }) {
    return (
      <DocsPage
        toc={toc}
        tableOfContent={{ style: 'clerk' }}
        breadcrumb={{ includeRoot: false }}
      >
        <DocsTitle>{frontmatter.title}</DocsTitle>
        {frontmatter.description ? (
          <DocsDescription>{frontmatter.description}</DocsDescription>
        ) : null}
        <DocsBody>
          <MDX components={getMDXComponents()} />
        </DocsBody>
      </DocsPage>
    )
  },
})
