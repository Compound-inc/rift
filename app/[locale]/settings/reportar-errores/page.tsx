"use client";

import React, { useState, useEffect } from "react";
import { useTranslations } from "next-intl";
import { SettingsSection } from "@/components/settings/SettingsSection";
import { SettingsDivider } from "@/components/settings/SettingsDivider";
import { FieldSet, Field, FieldLabel, FieldDescription, FieldContent, FieldError, FieldGroup } from "@/components/ai/ui/field";
import { Input } from "@/components/ai/ui/input";
import { Select, SelectTrigger, SelectContent, SelectItem, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ai/ui/textarea";
import { Button } from "@/components/ai/ui/button";
import { useRouter } from "next/navigation";
import { useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";

export default function ReportarErroresPage() {
  const t = useTranslations("Settings.Pages");
  const tReport = useTranslations("Settings.ReportErrors");
  const router = useRouter();
  const reportBug = useMutation(api.bugs.report);
  const [titulo, setTitulo] = useState("");
  const [descripcion, setDescripcion] = useState("");
  const [pasos, setPasos] = useState("");
  const [priority, setPriority] = useState<"low" | "medium" | "high" | "critical" | "">("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitStatus, setSubmitStatus] = useState<'idle' | 'submitting' | 'success'>('idle');
  const [errors, setErrors] = useState<{ [k: string]: string | undefined }>({});

  const validate = () => {
    const newErrors: { [k: string]: string | undefined } = {};
    if (!titulo.trim()) newErrors.titulo = tReport("errorTitleRequired");
    if (!descripcion.trim()) newErrors.descripcion = tReport("errorDescriptionRequired");
    if (priority === "") newErrors.priority = tReport("errorPriorityRequired");
    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validate()) return;
    setIsSubmitting(true);
    setSubmitStatus('submitting');
    try {
      await reportBug({
        title: titulo,
        description: descripcion,
        stepsToReproduce: pasos || undefined,
        priority: priority as "low" | "medium" | "high" | "critical",
        browserDetails: typeof navigator !== "undefined"
          ? `${navigator.userAgent}; lang=${(navigator as any).language || ""}; platform=${(navigator as any).platform || ""}; vendor=${(navigator as any).vendor || ""}`
          : "",
      });
      setTitulo("");
      setDescripcion("");
      setPasos("");
      setPriority("");
      setSubmitStatus('success');
      router.refresh();
      if (typeof window !== "undefined") {
        import("sonner").then((m) => m.toast?.success?.(tReport("toastSuccess")))
          .catch(() => {});
      }
    } catch (err) {
      if (typeof window !== "undefined") {
        import("sonner").then((m) => m.toast?.error?.(tReport("toastError")))
          .catch(() => {});
      }
      console.error(err);
      setSubmitStatus('idle');
    } finally {
      setIsSubmitting(false);
    }
  };

  useEffect(() => {
    if (submitStatus === 'success') {
      const timer = setTimeout(() => {
        setSubmitStatus('idle');
      }, 2000);
      return () => clearTimeout(timer);
    }
  }, [submitStatus]);

  return (
    <div className="py-6 px-4 md:py-12 md:px-12 flex flex-col max-w-4xl min-w-0 md:min-w-[520px] w-full min-h-full box-border bg-background dark:bg-popover-main">
      <SettingsSection
        title={t("reportErrorsTitle")}
        description={t("reportErrorsDescription")}
      >
        <form onSubmit={handleSubmit} className="w-full">
          <FieldSet>
            <div className="flex gap-4">
              <Field className="flex-1">
                <FieldLabel>{tReport("titleLabel")}</FieldLabel>
                <FieldContent>
                  <Input
                    placeholder={tReport("titlePlaceholder")}
                    value={titulo}
                    className="border border-gray-200 dark:border-border bg-white dark:bg-popover-secondary rounded-lg"
                    onChange={(e) => setTitulo(e.target.value)}
                    maxLength={72}
                  />
                  {errors.titulo && <FieldError>{errors.titulo}</FieldError>}
                </FieldContent>
              </Field>
              <FieldGroup className="w-48 flex-shrink-0">
                <Field>
                  <FieldLabel>{tReport("priorityLabel")}</FieldLabel>
                  <FieldContent>
                    <Select value={priority} onValueChange={(v) => setPriority(v as "low" | "medium" | "high" | "critical")} >
                      <SelectTrigger className="border border-gray-200 dark:border-border bg-white dark:bg-popover-secondary rounded-lg dark:hover:bg-popover-secondary">
                        <SelectValue placeholder={tReport("selectPriority")} />
                      </SelectTrigger>
                      <SelectContent className="border border-gray-200 dark:border-border bg-white dark:bg-popover-secondary rounded-lg">
                        <SelectItem value="low">{tReport("priorityLow")}</SelectItem>
                        <SelectItem value="medium">{tReport("priorityMedium")}</SelectItem>
                        <SelectItem value="high">{tReport("priorityHigh")}</SelectItem>
                        <SelectItem value="critical">{tReport("priorityCritical")}</SelectItem>
                      </SelectContent>
                    </Select>
                    {errors.priority && <FieldError>{errors.priority}</FieldError>}
                  </FieldContent>
                </Field>
              </FieldGroup>
            </div>
            <Field>
              <FieldLabel>{tReport("descriptionLabel")}</FieldLabel>
              <FieldContent>
                <Textarea
                  placeholder={tReport("descriptionPlaceholder")}
                  value={descripcion}
                  onChange={(e) => setDescripcion(e.target.value)}
                  className="min-h-28 border border-gray-200 dark:border-border bg-white dark:bg-popover-secondary rounded-lg"
                  maxLength={1000}
                />
                {errors.descripcion && <FieldError>{errors.descripcion}</FieldError>}
                <div className="text-xs text-muted-foreground mt-1 text-right">
                  {descripcion.length} / 1000
                </div>
              </FieldContent>
            </Field>

            <Field>
              <FieldLabel>{tReport("stepsLabel")}</FieldLabel>
              <FieldContent>
                <Textarea
                  placeholder={tReport("stepsPlaceholder")}
                  value={pasos}
                  onChange={(e) => setPasos(e.target.value)}
                  className="min-h-24 border border-gray-200 dark:border-border bg-white dark:bg-popover-secondary rounded-lg"
                  maxLength={1000}
                />
                <div className="text-xs text-muted-foreground mt-1 text-right">
                  {pasos.length} / 1000
                </div>
              </FieldContent>
            </Field>

            <div className="flex justify-end gap-2 pt-2">
              <Button 
                type="submit" 
                variant={submitStatus === 'success' ? "default" : "accent"}
                disabled={submitStatus === 'submitting'} 
                className={
                  submitStatus === 'success'
                    ? "border border-green-200 dark:border-green-800 bg-green-50 dark:bg-green-900/20 text-green-800 dark:text-green-200 rounded-lg hover:bg-green-100 dark:hover:bg-green-900/40 disabled:opacity-50 disabled:cursor-not-allowed"
                    : "gap-2 border border-border/60 shadow-sm shadow-black/5 dark:shadow-black/30 text-white hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg font-medium"
                }
              >
                {submitStatus === 'submitting' ? tReport("sending") : submitStatus === 'success' ? tReport("sent") : tReport("submitButton")}
              </Button>
            </div>
          </FieldSet>
        </form>
      </SettingsSection>
    </div>
  );
}


