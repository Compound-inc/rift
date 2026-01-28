import { workos } from "@/app/api/workos";
import { CommetAPIError, CommetValidationError } from "@commet/node";
import { NextRequest, NextResponse } from "next/server";
import { commet } from "@/lib/commet";

export const POST = async (req: NextRequest) => {
  const productionDomain =
    process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL;
  const baseUrl = productionDomain
    ? `https://${productionDomain}`
    : "http://localhost:3000";

  const {
    userId,
    orgName,
    subscriptionLevel,
    organizationId: providedOrgId,
  } = await req.json();

  try {
    let targetOrganizationId = providedOrgId;

    // If no organization ID provided, try to find one or create one (WorkOS only)
    if (!targetOrganizationId) {
      const memberships =
        await workos.userManagement.listOrganizationMemberships({
          userId,
        });

      if (memberships.data.length > 0) {
        targetOrganizationId = memberships.data[0].organizationId;
      } else {
        if (!orgName) {
          return NextResponse.json(
            { error: "Organization Name is required to create a new organization" },
            { status: 400 }
          );
        }
        if (orgName.length > 50) {
          return NextResponse.json(
            { error: "Organization Name must be at most 50 characters" },
            { status: 400 }
          );
        }
        const organization = await workos.organizations.createOrganization({
          name: orgName,
        });

        await workos.userManagement.createOrganizationMembership({
          organizationId: organization.id,
          userId,
          roleSlug: "admin",
        });

        targetOrganizationId = organization.id;
      }
    }

    const level =
      typeof subscriptionLevel === "string"
        ? subscriptionLevel.toLowerCase()
        : "";

    // Enterprise: contact sales (landing uses mailto)
    if (level === "enterprise") {
      return NextResponse.json(
        { error: "Para el plan Enterprise, contacta a ventas." },
        { status: 400 }
      );
    }

    // Free: redirect to chat, no Commet call
    if (level === "free") {
      return NextResponse.json({
        success: true,
        url: `${baseUrl}/chat`,
        organizationId: targetOrganizationId,
      });
    }

    // Plus/Pro: Commet checkout
    if (level !== "plus" && level !== "pro") {
      return NextResponse.json(
        { error: "Plan no válido. Usa plus o pro." },
        { status: 400 }
      );
    }

    if (!process.env.COMMET_API_KEY) {
      return NextResponse.json(
        { error: "Billing is not configured." },
        { status: 503 }
      );
    }

    const user = await workos.userManagement.getUser(userId);
    const email = user?.email;
    if (!email) {
      return NextResponse.json(
        { error: "No se pudo obtener el email del usuario." },
        { status: 400 }
      );
    }

    await commet.customers.create({
      email,
      externalId: targetOrganizationId,
    });

    const subscription = await commet.subscriptions.create({
      externalId: targetOrganizationId,
      planCode: level,
    });

    const checkoutUrl = subscription.data?.checkoutUrl;
    if (!checkoutUrl) {
      return NextResponse.json(
        { error: "No se pudo generar el enlace de pago." },
        { status: 502 }
      );
    }

    return NextResponse.json({
      url: checkoutUrl,
      organizationId: targetOrganizationId,
    });
  } catch (error: unknown) {
    if (error instanceof CommetValidationError) {
      const msg =
        typeof error.validationErrors === "object"
          ? Object.values(error.validationErrors).flat().join(", ")
          : error.message;
      return NextResponse.json({ error: msg || "Validation error" }, { status: 400 });
    }
    if (error instanceof CommetAPIError) {
      const status = error.statusCode >= 400 && error.statusCode < 600
        ? error.statusCode
        : 502;
      return NextResponse.json(
        { error: error.message || "Billing error" },
        { status }
      );
    }
    const errorMessage =
      error instanceof Error ? error.message : "An error occurred";
    console.error(errorMessage, error);
    return NextResponse.json({ error: errorMessage }, { status: 500 });
  }
};
