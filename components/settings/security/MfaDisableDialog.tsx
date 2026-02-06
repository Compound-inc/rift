"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ai/ui/button";
import { SettingRow, SettingsInput } from "@/components/settings";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ai/ui/dialog";
import { deleteAuthFactor } from "@/actions/settings/security/deleteAuthFactor";
import { sendSecurityEmailVerification } from "@/actions/settings/security/sendSecurityEmailVerification";
import { confirmSecurityEmailVerification } from "@/actions/settings/security/confirmSecurityEmailVerification";
import { toast } from "sonner";

interface MfaDisableDialogProps {
  isPreDialogOpen: boolean;
  onPreDialogOpenChange: (open: boolean) => void;
  isDialogOpen: boolean;
  onDialogOpenChange: (open: boolean) => void;
  factorId: string;
  onSuccess: () => void;
  isPending: boolean;
}

export function MfaDisableDialog({
  isPreDialogOpen,
  onPreDialogOpenChange,
  isDialogOpen,
  onDialogOpenChange,
  factorId,
  onSuccess,
  isPending: parentIsPending,
}: MfaDisableDialogProps) {
  const t = useTranslations("Settings.Security");
  const [isPending, startTransition] = useTransition();
  const [deleteMfaStepUpCode, setDeleteMfaStepUpCode] = useState("");
  const [deleteMfaStepUpError, setDeleteMfaStepUpError] = useState<string | null>(null);
  const [deleteMfaStepUpVerified, setDeleteMfaStepUpVerified] = useState(false);

  const beginDeleteMfaStepUp = () =>
    startTransition(async () => {
      setDeleteMfaStepUpError(null);
      setDeleteMfaStepUpCode("");
      setDeleteMfaStepUpVerified(false);
      const res = await sendSecurityEmailVerification();
      if (!res.success) {
        setDeleteMfaStepUpError(res.error ?? t("couldNotSendCode"));
      }
    });

  const verifyDeleteMfaStepUp = () =>
    startTransition(async () => {
      setDeleteMfaStepUpError(null);
      const res = await confirmSecurityEmailVerification(deleteMfaStepUpCode);
      if (!res.success) {
        setDeleteMfaStepUpError(res.error);
        return;
      }
      setDeleteMfaStepUpVerified(true);
    });

  const onDeleteFactor = () =>
    startTransition(async () => {
      const result = await deleteAuthFactor(factorId);
      if (!result.success) {
        toast.error(result.error ?? t("mfaDisableError"));
        return;
      }
      toast.success(t("mfaDisabledSuccess"));
      onDialogOpenChange(false);
      onSuccess();
    });

  const openDeleteMfaFlow = () => {
    onPreDialogOpenChange(false);
    onDialogOpenChange(true);
    beginDeleteMfaStepUp();
  };

  const handleDialogOpenChange = (open: boolean) => {
    onDialogOpenChange(open);
    if (!open) {
      setDeleteMfaStepUpCode("");
      setDeleteMfaStepUpError(null);
      setDeleteMfaStepUpVerified(false);
    }
  };

  const isLoading = isPending || parentIsPending;

  return (
    <>
      {/* Pre-step-up confirmation for disabling MFA */}
      <Dialog
        open={isPreDialogOpen}
        onOpenChange={onPreDialogOpenChange}
      >
        <DialogContent 
          className="max-w-md rounded-2xl border border-border/50 bg-white/95 dark:bg-popover-main shadow-2xl !data-[state=closed]:animate-none !data-[state=closed]:fade-out-0 !data-[state=closed]:zoom-out-100 !duration-0"
          showCloseButton={false}
          onInteractOutside={(e) => e.preventDefault()}
          onEscapeKeyDown={(e) => e.preventDefault()}
        >
          <div className="space-y-6 p-2">
            <DialogHeader className="space-y-2">
              <DialogTitle className="text-2xl font-bold text-foreground dark:text-popover-text">
                {t("verifyIdentity")}
              </DialogTitle>
              <DialogDescription className="text-base text-muted-foreground leading-relaxed">
                {t("mfaVerifyIdentityDescription")}
              </DialogDescription>
            </DialogHeader>
            <div className="pt-4 border-t border-border/30">
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => onPreDialogOpenChange(false)}
                  disabled={isLoading}
                  className="cursor-pointer rounded-lg font-medium"
                >
                  {t("cancel")}
                </Button>
                <Button
                  type="button"
                  variant="accent"
                  onClick={openDeleteMfaFlow}
                  disabled={isLoading}
                  className="gap-2 border border-border/60 shadow-sm shadow-black/5 dark:shadow-black/30 text-white hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg font-medium min-w-[150px]"
                >
                  {t("continue")}
                </Button>
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog 
        open={isDialogOpen} 
        onOpenChange={handleDialogOpenChange}
      >
        <DialogContent 
          className="max-w-md rounded-2xl border border-border/50 bg-white/95 dark:bg-popover-main shadow-2xl !data-[state=closed]:animate-none !data-[state=closed]:fade-out-0 !data-[state=closed]:zoom-out-100 !duration-0"
          showCloseButton={false}
          onInteractOutside={(e) => e.preventDefault()}
          onEscapeKeyDown={(e) => e.preventDefault()}
        >
          <div className="space-y-6 p-2">
            <DialogHeader className="space-y-2">
              <DialogTitle className="text-2xl font-bold text-foreground dark:text-popover-text">
                {t("mfaDisableTitle")}
              </DialogTitle>
              <DialogDescription className="text-base text-muted-foreground leading-relaxed">
                {t("mfaDisableDescription")}
              </DialogDescription>
            </DialogHeader>

            {!deleteMfaStepUpVerified ? (
              <div className="space-y-4">
                <SettingRow label={t("verificationCode")}>
                  <SettingsInput
                    type="text"
                    value={deleteMfaStepUpCode}
                    onChange={(e) => {
                      setDeleteMfaStepUpCode(
                        e.target.value.replace(/\D/g, "").slice(0, 6),
                      );
                      setDeleteMfaStepUpError(null);
                    }}
                    width="w-full"
                    placeholder="123456"
                    error={!!deleteMfaStepUpError}
                  />
                </SettingRow>

                {deleteMfaStepUpError && (
                  <div className="flex items-center gap-2 text-sm text-destructive">
                    <span>{deleteMfaStepUpError}</span>
                  </div>
                )}

                <div className="pt-4 border-t border-border/30 space-y-3">
                  <div className="flex justify-end gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => handleDialogOpenChange(false)}
                      disabled={isLoading}
                      className="cursor-pointer rounded-lg font-medium"
                    >
                      {t("cancel")}
                    </Button>
                    <Button
                      type="button"
                      variant="accent"
                      onClick={verifyDeleteMfaStepUp}
                      disabled={isLoading || deleteMfaStepUpCode.length !== 6}
                      className="gap-2 border border-border/60 shadow-sm shadow-black/5 dark:shadow-black/30 text-white hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg font-medium min-w-[150px]"
                    >
                      {isLoading ? t("verifying") : t("verify")}
                    </Button>
                  </div>
                  <button
                    type="button"
                    className="text-sm text-gray-500 hover:text-gray-700 dark:text-text-muted dark:hover:text-white underline underline-offset-4"
                    onClick={beginDeleteMfaStepUp}
                    disabled={isLoading}
                  >
                    {t("resendCode")}
                  </button>
                </div>
              </div>
            ) : (
              <div className="pt-4 border-t border-border/30 space-y-3">
                <div className="flex justify-end gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => handleDialogOpenChange(false)}
                    disabled={isLoading}
                    className="cursor-pointer rounded-lg font-medium"
                  >
                    {t("cancel")}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={onDeleteFactor}
                    disabled={isLoading}
                    className="cursor-pointer rounded-lg font-medium gap-2 min-w-[150px]"
                  >
                    {isLoading ? t("disabling") : t("disableMfa")}
                  </Button>
                </div>
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
