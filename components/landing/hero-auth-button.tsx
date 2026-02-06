"use client";

import { Link } from "@/i18n/navigation";
import { Button } from "@/components/ai/ui/button";
import { Authenticated, Unauthenticated, AuthLoading } from "convex/react";
import { useTranslations } from "next-intl";

export default function HeroAuthButton() {
  const t = useTranslations("Landing.Hero");
  return (
    <>
      <AuthLoading>
        <Button variant="accent" size="lg" className="font-semibold text-white pointer-events-none" disabled>
          <span className="invisible">{t("subscribe")}</span>
        </Button>
      </AuthLoading>
      
      <Authenticated>
        <Button asChild variant="accent" size="lg" className="font-semibold text-white">
          <Link href="/chat">{t("goToChat")}</Link>
        </Button>
      </Authenticated>
      
      <Unauthenticated>
        <Button asChild variant="accent" size="lg" className="font-semibold text-white">
          <Link href="/#pricing">{t("subscribe")}</Link>
        </Button>
      </Unauthenticated>
    </>
  );
}

