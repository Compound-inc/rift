import { defineConfig } from 'vite'
import { nitro } from 'nitro/vite'
import { devtools } from '@tanstack/devtools-vite'
import { paraglideVitePlugin } from '@inlang/paraglide-js'
import fumadocsMdx from 'fumadocs-mdx/vite'
import tsconfigPaths from 'vite-tsconfig-paths'

import { tanstackStart } from '@tanstack/react-start/plugin/vite'

import viteReact from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import * as DocsConfig from './source.config'

const config = defineConfig(async ({ command }) => {
  const isDevServer = command === 'serve'

  return {
    /**
     * Expose non-secret feature-flag env vars to the client so browser code
     * and server code resolve the same runtime flag values.
     */
    envPrefix: ['VITE_', 'ENABLE_'],
    resolve: {
      dedupe: [
        '@rocicorp/zero',
        '@rocicorp/zero/react',
        '@rocicorp/zero-virtual',
      ],
    },
    server: {
      allowedHosts: ['omarchy-1.echo-tailor.ts.net'],
    },
    optimizeDeps: {
      exclude: [
        'streamdown',
        '@streamdown/code',
        '@streamdown/math',
        '@streamdown/mermaid',
        '@rocicorp/zero',
        '@rocicorp/zero/react',
        '@rocicorp/zero-virtual',
        '@tanstack/start-server-core',
        '@tanstack/start-client-core',
        '@tanstack/react-start',
        '@tanstack/react-start/client',
        '@tanstack/react-start/server',
      ],
    },
    ssr: {
      noExternal: [
        'streamdown',
        '@streamdown/code',
        '@streamdown/math',
        '@streamdown/mermaid',
        '@rocicorp/zero-virtual',
      ],
    },
    plugins: [
      await fumadocsMdx(DocsConfig),
      ...(isDevServer
        ? [
            paraglideVitePlugin({
              project: './project.inlang',
              outdir: './src/paraglide',
              outputStructure: 'message-modules',
              cookieName: 'PARAGLIDE_LOCALE',
              strategy: ['cookie', 'preferredLanguage', 'baseLocale'],
            }),
          ]
        : []),
      devtools(),
      tsconfigPaths({ projects: ['./tsconfig.json'] }),
      tailwindcss(),
      tanstackStart({
        prerender: {
          enabled: true,
          crawlLinks: true,
          filter: ({ path }) => path === '/docs' || path.startsWith('/docs/'),
        },
        pages: [
          {
            path: '/docs',
            prerender: {
              enabled: true,
            },
          },
          {
            path: '/docs/es',
            prerender: {
              enabled: true,
            },
          },
          {
            path: '/docs/he',
            prerender: {
              enabled: true,
            },
          },
        ],
      }),
      nitro({
        preset: 'bun',
        compressPublicAssets: {
          gzip: true,
          brotli: true,
        },
      }),
      viteReact({
        babel: {
          plugins: ['babel-plugin-react-compiler'],
        },
      }),
    ],
  }
})

export default config
