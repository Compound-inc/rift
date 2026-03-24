import { NextResponse } from "next/server";

export async function GET() {
  try {
    const convexSiteUrl = process.env.CONVEX_SITE_URL;
    const convexAdminToken = process.env.CONVEX_ADMIN_TOKEN;

    if (!convexSiteUrl) {
      return NextResponse.json(
        { error: "CONVEX_SITE_URL is required" },
        { status: 500 }
      );
    }

    if (!convexAdminToken) {
      return NextResponse.json(
        { error: "CONVEX_ADMIN_TOKEN is required" },
        { status: 500 }
      );
    }

    const response = await fetch(`${convexSiteUrl}/admin/organizations`, {
      method: "GET",
      headers: {
        "Authorization": `Bearer ${convexAdminToken}`,
        "Content-Type": "application/json",
      },
    });

    if (!response.ok) {
      const errorData = await response.json();
      return NextResponse.json(
        { error: errorData.error || "Failed to fetch organizations" },
        { status: response.status }
      );
    }

    const organizations = await response.json();
    return NextResponse.json(organizations);
  } catch (error) {
    console.error("Admin organizations API error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}
