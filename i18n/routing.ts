import { defineRouting } from "next-intl/routing";

export const routing = defineRouting({
  locales: ["es", "en"],
  defaultLocale: "es",
  localePrefix: "as-needed",
  // Chat is only at /[locale]/chat (e.g. /es/chat, /en/chat); no clean /chat URL
});
