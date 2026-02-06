"use client";

import { useTranslations } from "next-intl";
import { SettingsSection } from "@/components/settings/SettingsSection";
import { InstructionManager } from "@/components/custom-instructions/InstructionManager";

export default function CustomInstructionsPage() {
  const t = useTranslations("Settings.CustomInstructions");
  return (
    <div className="py-6 px-4 md:py-12 md:px-12 flex flex-col max-w-4xl min-w-0 md:min-w-[520px] w-full min-h-full box-border">
      <SettingsSection
        title={t("title")}
        description={t("description")}
      >
        <div className="space-y-6">
          <InstructionManager />
        </div>
      </SettingsSection>
    </div>
  );
}
