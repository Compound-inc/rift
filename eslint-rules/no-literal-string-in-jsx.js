/**
 * ESLint rule adapted from WorkOS/FormatJS approach (see workos.com/blog/llms-are-tres-bien-at-localization).
 * Detects hardcoded user-facing strings in JSX so they can be moved to next-intl (getTranslations/useTranslations).
 *
 * Flags:
 * 1. JSX text nodes (e.g. >Hello<) that are not just whitespace.
 * 2. String literals in user-facing props: aria-label, title, placeholder, label, content, alt.
 *
 * Does NOT flag:
 * - Props whose value is a call like t("key") or t.rich(...) (next-intl).
 * - String literals that are arguments to t() inside expressions.
 */

const USER_FACING_PROPS = [
  "aria-label",
  "title",
  "placeholder",
  "label",
  "content",
  "alt",
  "summary",
  "description", // when used for visible text
];

/** @type {import("eslint").Rule.RuleModule} */
module.exports = {
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Disallow literal strings in JSX; use next-intl getTranslations/useTranslations (t()) instead.",
      recommended: true,
    },
    schema: [
      {
        type: "object",
        properties: {
          props: {
            type: "object",
            properties: {
              include: {
                type: "array",
                items: {
                  type: "array",
                  items: { type: "string" },
                  minItems: 2,
                  maxItems: 2,
                },
                description:
                  "List of [componentName, propName] to check; '*' for any component.",
              },
            },
          },
          translationFunctionNames: {
            type: "array",
            items: { type: "string" },
            description: "Function names that are treated as translation calls (e.g. t, translate).",
          },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      literalText:
        "Use next-intl: replace literal JSX text with {{expression}} (e.g. t('key') from getTranslations/useTranslations).",
      literalProp:
        "Use next-intl: replace literal string in '{{prop}}' with {{expression}} (e.g. t('key')).",
    },
  },

  create(context) {
    const options = context.options[0] || {};
    const translationCallees = new Set(
      options.translationFunctionNames || ["t", "translate"]
    );

    /** Check if expression is a translation call (t("key") or translate("key")). */
    function isTranslationCall(node) {
      if (!node || node.type !== "CallExpression") return false;
      const name =
        node.callee.type === "Identifier"
          ? node.callee.name
          : node.callee.type === "MemberExpression" &&
              node.callee.property.type === "Identifier"
            ? node.callee.property.name
            : null;
      return name != null && translationCallees.has(name);
    }

    /** Props to check: from options or default USER_FACING_PROPS (any component). */
    let propsToCheck = USER_FACING_PROPS;
    if (options.props?.include?.length) {
      const list = options.props.include;
      const anyComponent = list.some(([comp]) => comp === "*");
      if (anyComponent) {
        const propSet = new Set(list.filter(([c]) => c === "*").map(([, p]) => p));
        propsToCheck = propSet.size ? [...propSet] : USER_FACING_PROPS;
      }
    }

    return {
      JSXText(node) {
        const value = node.value.trim();
        if (value === "") return;
        context.report({
          node,
          messageId: "literalText",
          data: { expression: "t('key')" },
        });
      },

      JSXAttribute(node) {
        const propName =
          node.name.type === "JSXIdentifier" ? node.name.name : null;
        if (!propName || !propsToCheck.includes(propName)) return;

        const value = node.value;
        if (!value) return;

        // Allow: aria-label={t("key")} -> value.expression is CallExpression
        if (value.type === "JSXExpressionContainer") {
          const expr = value.expression;
          if (isTranslationCall(expr)) return;
          // Allow other expressions (e.g. variables that hold translated string)
          if (expr.type !== "Literal") return;
          // Flag: aria-label={"raw string"}
          if (typeof expr.value === "string" && expr.value.trim() !== "") {
            context.report({
              node: value,
              messageId: "literalProp",
              data: { prop: propName, expression: "t('key')" },
            });
          }
          return;
        }

        // value.type === 'Literal' for aria-label="raw string"
        if (value.type === "Literal" && typeof value.value === "string") {
          if (value.value.trim() === "") return;
          context.report({
            node: value,
            messageId: "literalProp",
            data: { prop: propName, expression: "t('key')" },
          });
        }
      },
    };
  },
};
