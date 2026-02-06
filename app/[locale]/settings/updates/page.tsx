"use client";

import { useTranslations } from "next-intl";
import { SettingsSection } from "@/components/settings";
import { EarlyAccessIcon } from "@/components/ui/icons/landing-icons";

interface UpdateMeta {
  id: string;
  version: string;
  date: string;
  isInstalled?: boolean;
  featureCount: number;
}

const updatesMeta: UpdateMeta[] = [
  { id: "1.2.0", version: "1.2.0", date: "2026-01-06", isInstalled: true, featureCount: 5 },
  { id: "1.1.1", version: "1.1.1", date: "2025-11-27", isInstalled: true, featureCount: 5 },
  { id: "1.1.0", version: "1.1.0", date: "2024-11-24", isInstalled: true, featureCount: 8 },
  { id: "1.0.0", version: "1.0.0", date: "2025-10-13", isInstalled: true, featureCount: 7 },
];

function updateIdToKey(id: string): string {
  return id.replace(/\./g, "_");
}

export default function UpdatesPage() {
  const t = useTranslations("Settings.Pages");
  const tUpdates = useTranslations("Settings.Pages.Updates");
  return (
    <div className="py-6 px-4 md:py-12 md:px-12 flex flex-col max-w-4xl min-w-0 md:min-w-[520px] w-full min-h-full box-border">
      <SettingsSection
        title={t("updatesTitle")}
        description={t("updatesDescription")}
      >
        <div className="space-y-6">
          {updatesMeta.map((update) => {
            const key = updateIdToKey(update.id);
            const title = tUpdates(`${key}.title`);
            const description = tUpdates(`${key}.description`);
            const features = Array.from({ length: update.featureCount }, (_, i) =>
              tUpdates(`${key}.feature${i}`)
            );
            return (
              <div
                key={update.id}
                className="p-6 bg-white dark:bg-popover-secondary rounded-lg border border-gray-200 dark:border-border shadow-sm"
              >
                <div className="space-y-4">
                  <div className="flex items-start justify-between">
                    <div className="flex items-center space-x-3">
                      <EarlyAccessIcon className="size-8 text-gray-500 dark:text-popover-text" />
                      <div>
                        <p className="font-medium text-base leading-6 text-gray-900 dark:text-white">
                          {title}
                        </p>
                        <p className="text-gray-500 dark:text-text-muted text-sm leading-5 mt-1">
                          {t("versionLabel")} {update.version} •{" "}
                          {new Date(update.date).toLocaleDateString(undefined, {
                            dateStyle: "medium",
                          })}
                        </p>
                      </div>
                    </div>
                  </div>

                  <p className="text-gray-500 dark:text-text-muted text-sm leading-5">
                    {description}
                  </p>

                  <div className="space-y-2">
                    <h4 className="text-sm font-medium text-gray-900 dark:text-white">
                      {t("featuresLabel")}
                    </h4>
                    <ul className="space-y-1">
                      {features.map((feature, index) => (
                        <li
                          key={index}
                          className="flex items-start space-x-2 text-sm text-gray-600 dark:text-text-muted"
                        >
                          <div className="w-1.5 h-1.5 mt-2 bg-gray-400 rounded-full flex-shrink-0" />
                          <span>{feature}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </SettingsSection>
    </div>
  );
}
