"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ai/ui/button";
import { UpgradeModal } from "./UpgradeModal";
import { usePricingContext } from "@/lib/use-pricing-context";

export function UpgradeButton() {
  const t = useTranslations("Chat.Upgrade");
  const pricingContext = usePricingContext();
  const [isModalOpen, setIsModalOpen] = useState(false);

  if (
    pricingContext.isLoading ||
    !pricingContext.isAuthenticated ||
    pricingContext.currentPlan !== "free"
  ) {
    return null;
  }

  return (
    <>
      <Button
        type="button"
        variant="accent"
        onClick={() => setIsModalOpen(true)}
        className="text-xs px-4"
      >
        {t("buttonLabel")}
      </Button>
      <UpgradeModal isOpen={isModalOpen} onClose={() => setIsModalOpen(false)} />
    </>
  );
}
