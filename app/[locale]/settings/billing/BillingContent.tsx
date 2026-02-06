"use client";

import { useQuery, useConvexAuth } from "convex/react";
import { useTranslations } from "next-intl";
import { api } from "@/convex/_generated/api";
import { AlertTriangle } from "lucide-react";
import { BillingButton } from "./BillingButton";
import { BillingSkeleton } from "./BillingSkeleton";

// Precios estimados en MXN (Hardcoded para visualización)
// Plus: ~$10 USD -> $200 MXN
// Pro: (autumn.config.ts) $490 MXN base
const PLAN_PRICES_MXN = {
  plus: 190,
  pro: 490,
  enterprise: 0,
} as const;

const STATUS_KEYS: Record<string, string> = {
  active: "statusActive",
  canceled: "statusCanceled",
  incomplete: "statusIncomplete",
  past_due: "statusPastDue",
  trialing: "statusTrialing",
  none: "statusNone",
};

function StatusBadge({ status, t }: { status: string; t: (k: string) => string }) {
  const styles = {
    active: "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400",
    canceled: "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400",
    incomplete: "bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-400",
    past_due: "bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-400",
    trialing: "bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400",
    none: "bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-400",
  } as const;

  const statusKey = (status as keyof typeof styles) || "none";
  const labelKey = STATUS_KEYS[statusKey] ?? "statusNone";

  return (
    <span className={`px-2.5 py-0.5 rounded-full text-xs font-medium ${styles[statusKey]}`}>
      {t(labelKey)}
    </span>
  );
}

function formatPrice(amount: number): string {
  return new Intl.NumberFormat("es-MX", {
    style: "currency",
    currency: "MXN",
  }).format(amount);
}

export function BillingContent() {
  const t = useTranslations("Settings.Billing");
  const { isAuthenticated } = useConvexAuth();
  
  // Fetch billing info using useQuery
  const billingInfo = useQuery(
    api.organizations.getOrganizationBillingInfo,
    isAuthenticated ? {} : "skip"
  );

  // Show skeleton while loading
  if (billingInfo === undefined) {
    return <BillingSkeleton />;
  }

  // Show error if query failed or no data
  if (billingInfo === null) {
    return (
      <div className="p-6 bg-red-50 dark:bg-red-900/20 rounded-lg border border-red-200 dark:border-red-900/50 flex items-start space-x-3">
        <AlertTriangle className="w-5 h-5 text-red-600 dark:text-red-400 mt-0.5" />
        <div>
          <h3 className="text-sm font-medium text-red-800 dark:text-red-300">{t("notFoundTitle")}</h3>
          <p className="text-sm text-red-700 dark:text-red-400 mt-1">
            {t("notFoundDescription")}
          </p>
        </div>
      </div>
    );
  }

  const planKey = (billingInfo.plan as keyof typeof PLAN_PRICES_MXN) || "plus";
  const seatQuantity = 1;
  const unitPrice = PLAN_PRICES_MXN[planKey] || 0;
  const totalPrice = unitPrice * seatQuantity;

  return (
    <div className="space-y-6">
      {/* Plan Card */}
      <div className="p-6 bg-white dark:bg-popover-secondary rounded-lg border border-gray-200 dark:border-border shadow-sm">
        <div className="flex justify-between items-start mb-6">
          <div>
            <h3 className="text-lg font-semibold text-gray-900 dark:text-white mb-1">
              {t("currentPlan")}
            </h3>
            <div className="flex items-center space-x-2">
              <span className="text-2xl font-bold capitalize text-gray-900 dark:text-white">
                {billingInfo.plan || t("free")}
              </span>
              <StatusBadge status={billingInfo.productStatus} t={t} />
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-6 border-t border-gray-100 dark:border-border/50">
          {billingInfo.plan !== "enterprise" && (
            <div>
              <BillingButton workosId={billingInfo.workosId} />
            </div>
          )}
          {billingInfo.plan !== "enterprise" && (
            <div>
              <p className="text-sm font-medium text-gray-500 dark:text-text-muted mb-2">
                {t("monthlyPayment")}
              </p>
              <div className="flex items-center text-gray-900 dark:text-white">
                <span className="text-lg font-semibold">
                  {formatPrice(totalPrice)}
                </span>
                <span className="text-xs text-gray-500 ml-2">
                  ({seatQuantity} {seatQuantity === 1 ? t("seat") : t("seats")})
                </span>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

