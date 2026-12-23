import { createFileRoute } from '@tanstack/react-router'
import { getPlatformBindings } from '@/lib/backend/platform/request-scope'

/**
 * Serves the rift-web.pdf brochure directly at /qr.
 *
 * Returning raw PDF bytes with `Content-Type: application/pdf` lets the
 * browser open its native PDF viewer. This avoids every cross-browser
 * iframe/embed quirk (Chrome mobile "Open" button, Safari 1-page limit, etc.)
 * because the browser handles the file exactly like S3 or any static host.
 *
 * The file ships as a static asset; Workers have no filesystem, so it is read
 * through the `ASSETS` binding and re-served with an inline disposition.
 */
export const Route = createFileRoute('/qr')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const assets = getPlatformBindings()?.ASSETS
        const assetUrl = new URL('/rift-web.pdf', request.url)
        if (!assets) return Response.redirect(assetUrl.toString(), 302)

        const asset = await assets.fetch(assetUrl.toString())
        if (!asset.ok) return new Response('PDF not found', { status: 404 })
        return new Response(asset.body, {
          headers: {
            'Content-Type': 'application/pdf',
            'Content-Disposition': 'inline; filename="rift-web.pdf"',
          },
        })
      },
    },
  },
})
