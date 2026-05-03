import { createFromSource } from 'fumadocs-core/search/server'
import { docsSource } from '@/lib/docs/source'

/**
 * Orama does not ship a dedicated Hebrew analyzer, so Hebrew docs currently use
 * the English tokenizer as a graceful fallback while English and Spanish use
 * their native analyzers.
 */
export const { GET } = createFromSource(docsSource, {
  localeMap: {
    en: { language: 'english' },
    es: { language: 'spanish' },
    he: { language: 'english' },
  },
})
