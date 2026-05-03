import { docsClientLoader } from './docs-client-loader'
import { RiftDocsLayout } from './rift-docs-layout'
import type { DocsPageLoaderData } from '@/lib/docs/docs.functions'

/**
 * Shared route view for all docs entry points.
 *
 * The route loaders only need to provide the serialized tree + compiled MDX
 * path; this component stitches the navigation shell and page body together.
 */
export function DocsRoutePage({ data }: { data: DocsPageLoaderData }) {
  return (
    <RiftDocsLayout data={data}>
      {docsClientLoader.useContent(data.path)}
    </RiftDocsLayout>
  )
}
