"use client";

/** Opens Commet Customer Portal. Portal URL is resolved server-side from session (organizationId). */
export function BillingButton({ stripeCustomerId: _stripeCustomerId }: { stripeCustomerId?: string }) {
  const handleManageBilling = () => {
    window.location.href = "/api/commet/portal";
  };

  return (
    <button
      onClick={handleManageBilling}
      className="inline-flex h-9 items-center rounded-md bg-accent px-3 text-sm font-medium text-white hover:bg-accent-strong disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer"
    >
      Gestionar Suscripción
    </button>
  );
}
