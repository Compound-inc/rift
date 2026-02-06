import type { PlanSlug } from "@/lib/pricing-context";

export type LandingPlan = {
  slug: PlanSlug;
  priceAmount: number | null;
  currency: "MXN" | "USD";
  featureCount: number;
  href: string;
  popular?: boolean;
  gradientId: "1" | "2" | "3";
};

export const landingPlans: LandingPlan[] = [
  {
    slug: "plus",
    priceAmount: 190,
    currency: "MXN",
    featureCount: 4,
    href: "/sign-up?plan=plus",
    gradientId: "1",
  },
  {
    slug: "pro",
    priceAmount: 490,
    currency: "MXN",
    featureCount: 5,
    href: "/sign-up?plan=pro",
    popular: true,
    gradientId: "2",
  },
  {
    slug: "enterprise",
    priceAmount: null,
    currency: "MXN",
    featureCount: 6,
    href: "mailto:sales@rift.mx",
    gradientId: "3",
  },
];
