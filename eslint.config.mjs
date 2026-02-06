import nextConfig from "eslint-config-next";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

// Custom rule adapted from WorkOS/FormatJS approach (workos.com/blog/llms-are-tres-bien-at-localization)
// Detects hardcoded strings in JSX so they get translated via next-intl.
const noLiteralStringInJsx = require("./eslint-rules/no-literal-string-in-jsx.js");

/** @type {import("eslint").Linter.Config[]} */
const config = [
  ...nextConfig,
  {
    files: ["**/*.tsx"],
    plugins: {
      "next-intl-i18n": {
        rules: {
          "no-literal-string-in-jsx": noLiteralStringInJsx,
        },
      },
    },
    rules: {
      "next-intl-i18n/no-literal-string-in-jsx": "warn",
    },
  },
];

export default config;
