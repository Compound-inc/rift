import { defineDocs } from 'fumadocs-mdx/config'
import { z } from 'zod'

/**
 * Shared frontmatter contract for Rift docs pages.
 *
 * Keeping the schema explicit gives route loaders a predictable title /
 * description surface for metadata and makes authoring mistakes fail at build
 * time instead of silently degrading navigation.
 */
const DocsFrontmatterSchema = z.object({
  title: z.string(),
  description: z.string().optional(),
  icon: z.string().optional(),
})

export const docs = defineDocs({
  dir: 'content/docs',
  docs: {
    schema: DocsFrontmatterSchema,
  },
})
