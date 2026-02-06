import { authkitMiddleware } from "@workos-inc/authkit-nextjs";
import createMiddleware from "next-intl/middleware";
import { NextResponse } from "next/server";
import type { NextFetchEvent } from "next/server";
import { NextRequest } from "next/server";
import { routing } from "./i18n/routing";

const LOCALE_COOKIE_NAME = "NEXT_LOCALE";

function isChatWithoutLocale(pathname: string): boolean {
  return pathname === "/chat" || pathname.startsWith("/chat/");
}

function getLocaleFromRequest(request: NextRequest): string {
  const locale =
    request.cookies.get(LOCALE_COOKIE_NAME)?.value ??
    request.headers.get("accept-language")?.split(",")[0]?.slice(0, 2) ??
    routing.defaultLocale;
  return routing.locales.includes(locale as "es" | "en")
    ? locale
    : routing.defaultLocale;
}

// Dynamic redirect URI for Vercel preview deployments
const REDIRECT_PATHNAME = "/callback";

const REDIRECT_ORIGIN =
  process.env.VERCEL_ENV === "production"
    ? "https://rift.mx"
    : process.env.VERCEL_ENV === "preview"
      ? "https://dev.rift.mx"
      : "http://localhost:3000";

const REDIRECT_URI = new URL(REDIRECT_PATHNAME, REDIRECT_ORIGIN);

const handleI18nRouting = createMiddleware(routing);

const authMiddleware = authkitMiddleware({
  redirectUri: REDIRECT_URI.href,
  eagerAuth: true,
  middlewareAuth: {
    enabled: true,
    unauthenticatedPaths: [
      "/",
      "/share/:path*",
      "/sign-in",
      "/sign-up",
      "/callback",
      "/api/sign-in",
      "/api/sign-up",
      "/terms-of-service",
      "/privacy-policy",
      "/models",
      "/relay-7ls5/:path*",
      "/relay-7ls5/static/:path*",
      // Locale-prefixed so withAuth() sees middleware as "covered" (es + en)
      "/es",
      "/es/share/:path*",
      "/es/sign-in",
      "/es/sign-up",
      "/es/terms-of-service",
      "/es/privacy-policy",
      "/es/models",
      "/en",
      "/en/share/:path*",
      "/en/sign-in",
      "/en/sign-up",
      "/en/terms-of-service",
      "/en/privacy-policy",
      "/en/models",
    ],
  },
});

export default async function proxy(
  request: NextRequest,
  event: NextFetchEvent,
) {
  const pathname = request.nextUrl.pathname;
  const skipI18n =
    pathname.startsWith("/api/") ||
    pathname === "/callback" ||
    pathname.startsWith("/router");

  if (skipI18n) {
    return authMiddleware(request, event);
  }

  // Only /[locale]/chat is supported. Redirect bare /chat -> /{locale}/chat so the URL bar shows locale.
  if (isChatWithoutLocale(pathname)) {
    const locale = getLocaleFromRequest(request);
    const url = new URL(request.url);
    url.pathname = `/${locale}${pathname}`;
    return NextResponse.redirect(url, 307);
  }

  // 1. Run auth (request is already locale-prefixed, e.g. /es/chat)
  const authResponse = authMiddleware(request, event);
  const authResult =
    authResponse instanceof Promise ? await authResponse : authResponse;
  if (
    authResult &&
    "status" in authResult &&
    authResult.status >= 300 &&
    authResult.status < 400
  ) {
    return authResult;
  }
  // 2. Merge auth request headers so i18n forwards them; withAuth() requires x-workos-middleware
  let requestWithAuth = request;
  const authNextResponse = authResult as NextResponse & { request?: { headers: Headers } };
  if (authNextResponse?.request?.headers) {
    const merged = new Headers(request.headers);
    authNextResponse.request.headers.forEach((v: string, k: string) => merged.set(k, v));
    requestWithAuth = new NextRequest(request.url, {
      ...request,
      headers: merged,
    });
  }
  // 3. Run i18n (rewrite to [locale])
  const i18nResponse = handleI18nRouting(requestWithAuth);
  const i18nResult =
    i18nResponse instanceof Promise ? await i18nResponse : i18nResponse;

  // 4. Ensure auth headers reach the app: withAuth() requires x-workos-middleware.
  // Explicitly pass the request that has auth headers so the app receives them.
  const isRedirect =
    i18nResult &&
    "status" in i18nResult &&
    i18nResult.status >= 300 &&
    i18nResult.status < 400;
  if (!isRedirect && authNextResponse?.request?.headers) {
    const res = NextResponse.next({
      request: { headers: requestWithAuth.headers },
    });
    // Preserve next-intl response headers (e.g. Set-Cookie, Link)
    i18nResult?.headers?.forEach((v: string, k: string) =>
      res.headers.set(k, v),
    );
    return res;
  }

  return i18nResult;
}

export const config = {
  matcher: [
    // All routes except Next.js internals and static files
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/api/chat",
    "/api/generate-title",
    "/api/upload",
    "/api/:path*",
  ],
};