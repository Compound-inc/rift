import type { ReactNode } from "react";
import { type CheckoutResult } from "autumn-js";

export type CheckoutContentTranslations = (key: string, values?: Record<string, string | number>) => string;

function formatPlanName(name: string): string {
  const lower = name.toLowerCase();
  if (lower === "plus") return "Plus";
  if (lower === "pro") return "Pro";
  return name.charAt(0).toUpperCase() + name.slice(1).toLowerCase();
}

export const getCheckoutContent = (
  checkoutResult: CheckoutResult,
  t: CheckoutContentTranslations
): { title: ReactNode; message: ReactNode } => {
  const { product, current_product, next_cycle } = checkoutResult;
  const { is_one_off, is_free, has_trial, updateable } = product.properties;
  const scenario = product.scenario;

  const nextCycleAtStr = next_cycle
    ? new Date(next_cycle.starts_at).toLocaleDateString(undefined, { dateStyle: "long" })
    : undefined;

  const productName = formatPlanName(product.name);
  const currentProductName = current_product
    ? formatPlanName(current_product.name)
    : "";

  if (is_one_off) {
    return {
      title: <p>{t("buyTitle", { plan: productName })}</p>,
      message: <p>{t("buyMessage")}</p>,
    };
  }

  if (scenario == "active" && updateable) {
    if (updateable) {
      return {
        title: <p>{t("updateQuantityTitle")}</p>,
        message: <p>{t("updateQuantityMessage")}</p>,
      };
    }
  }

  if (has_trial) {
    return {
      title: <p>{t("trialTitle", { plan: productName })}</p>,
      message: <p>{t("trialMessage", { plan: productName, date: nextCycleAtStr ?? "" })}</p>,
    };
  }

  switch (scenario) {
    case "scheduled":
      return {
        title: <p>{t("scheduledTitle")}</p>,
        message: (
          <p>
            {t("scheduledMessage", { plan: productName, date: nextCycleAtStr ?? "" })}
          </p>
        ),
      };

    case "active":
      return {
        title: <p>{t("alreadyHaveTitle")}</p>,
        message: <p>{t("alreadyHaveMessage", { plan: productName })}</p>,
      };

    case "new":
      if (is_free) {
        return {
          title: <p>{t("activateTitle", { plan: productName })}</p>,
          message: <p>{t("activateMessage", { plan: productName })}</p>,
        };
      }

      return {
        title: <p>{t("subscribeTitle", { plan: productName })}</p>,
        message: <p>{t("subscribeMessage", { plan: productName })}</p>,
      };
    case "renew":
      return {
        title: <p>{t("renewTitle")}</p>,
        message: <p>{t("renewMessage", { plan: productName })}</p>,
      };

    case "upgrade":
      return {
        title: <p>{t("upgradeTitle", { plan: productName })}</p>,
        message: <p>{t("upgradeMessage", { plan: productName })}</p>,
      };

    case "downgrade":
      return {
        title: <p>{t("downgradeTitle", { plan: productName })}</p>,
        message: (
          <p>
            {t("downgradeMessage", {
              current: currentProductName,
              plan: productName,
              date: nextCycleAtStr ?? "",
            })}
          </p>
        ),
      };

    case "cancel":
      return {
        title: <p>{t("cancelSubscriptionTitle")}</p>,
        message: (
          <p>
            {t("cancelSubscriptionMessage", {
              plan: currentProductName,
              date: nextCycleAtStr ?? "",
            })}
          </p>
        ),
      };

    default:
      return {
        title: <p>{t("planChangeTitle")}</p>,
        message: <p>{t("planChangeMessage")}</p>,
      };
  }
};
