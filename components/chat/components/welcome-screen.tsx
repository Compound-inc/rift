import { motion } from "motion/react";
import React from "react";
import { useTranslations } from "next-intl";
import {
  IdeaIcon,
  BrainPersonIcon,
  GrowthIcon,
  LampIcon,
  DeskIcon,
  StudentIcon,
  DoddleLine,
} from "@/components/ui/icons/svg-icons";

interface WelcomeScreenProps {
  user: {
    firstName?: string | null;
    lastName?: string | null;
  } | null;
  onSuggestionClick?: (prompt: string) => void;
}

export function WelcomeScreen({ user, onSuggestionClick }: WelcomeScreenProps) {
  const t = useTranslations("Chat.Welcome");
  return (
    <div className="flex items-center justify-center min-h-[70vh]">
      <div className="text-center max-w-2xl">
        <div className="relative">
          <motion.h1
            className="text-4xl font-semibold text-gray-800 dark:text-gray-200 mb-4 flex items-center justify-center"
            layout
          >
            {t("hello")}
            {user && (user.firstName || user.lastName) && (
              <div className="relative inline-block ml-2">
                <motion.span
                  className="font-semibold animate-subtle-shine relative inline-block"
                  initial={{
                    opacity: 0,
                    x: -15,
                    scale: 0.95,
                    width: 0,
                  }}
                  animate={{
                    opacity: 1,
                    x: 0,
                    scale: 1,
                    width: "auto",
                  }}
                  transition={{
                    duration: 1.2,
                    ease: [0.16, 1, 0.3, 1],
                    opacity: {
                      duration: 1.2,
                      ease: [0.16, 1, 0.3, 1],
                    },
                    x: {
                      duration: 1.2,
                      ease: [0.16, 1, 0.3, 1],
                    },
                    scale: {
                      duration: 1.2,
                      ease: [0.16, 1, 0.3, 1],
                    },
                    width: {
                      duration: 1.2,
                      ease: [0.16, 1, 0.3, 1],
                    },
                  }}
                  style={{
                    overflow: "visible",
                    whiteSpace: "nowrap",
                  }}
                >
                  {user.firstName || user.lastName}
                </motion.span>
                <motion.div
                  className="absolute bottom-0 left-1/2 transform -translate-x-1/2 translate-y-1/2"
                  initial={{
                    opacity: 0,
                    scale: 0.8,
                    y: -5,
                  }}
                  animate={{
                    opacity: 1,
                    scale: 1,
                    y: 0,
                  }}
                  transition={{
                    duration: 1.5,
                    delay: 1.0,
                    ease: [0.16, 1, 0.3, 1],
                  }}
                >
                  <DoddleLine className="w-38 h-20 text-blue-600 dark:text-blue-400" />
                </motion.div>
              </div>
            )}
          </motion.h1>
        </div>
        <h2 className="text-3xl text-gray-600 dark:text-gray-400 font-normal mb-8">
          {t("whatDoYouWantToday")}
        </h2>

        {/* Prompt suggestions */}
        <div className="hidden md:grid md:grid-cols-2 gap-3 text-left">
          {[
            {
              icon: (
                <StudentIcon className="w-6 h-6 text-blue-600 dark:text-blue-400" />
              ),
              titleKey: "suggestion0Title" as const,
              promptKey: "suggestion0Prompt" as const,
            },
            {
              icon: (
                <IdeaIcon className="w-6 h-6 text-yellow-600 dark:text-yellow-400" />
              ),
              titleKey: "suggestion1Title" as const,
              promptKey: "suggestion1Prompt" as const,
            },
            {
              icon: (
                <BrainPersonIcon className="w-6 h-6 text-purple-600 dark:text-purple-400" />
              ),
              titleKey: "suggestion2Title" as const,
              promptKey: "suggestion2Prompt" as const,
            },
            {
              icon: (
                <DeskIcon className="w-6 h-6 text-green-600 dark:text-green-400" />
              ),
              titleKey: "suggestion3Title" as const,
              promptKey: "suggestion3Prompt" as const,
            },
            {
              icon: (
                <LampIcon className="w-6 h-6 text-orange-600 dark:text-orange-400" />
              ),
              titleKey: "suggestion4Title" as const,
              promptKey: "suggestion4Prompt" as const,
            },
            {
              icon: (
                <GrowthIcon className="w-6 h-6 text-emerald-600 dark:text-emerald-400" />
              ),
              titleKey: "suggestion5Title" as const,
              promptKey: "suggestion5Prompt" as const,
            },
          ].map((item, index) => (
            <div
              key={index}
              onClick={() => onSuggestionClick?.(t(item.promptKey))}
              className="bg-background-secondary rounded-3xl p-4 border border-border shadow-sm hover:bg-hover cursor-pointer"
            >
              <h3 className="font-medium text-gray-800 dark:text-gray-200 mb-2 flex items-center gap-2">
                {item.icon} {t(item.titleKey)}
              </h3>
              <p className="text-sm text-gray-600 dark:text-gray-400">
                {t(item.promptKey)}
              </p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}