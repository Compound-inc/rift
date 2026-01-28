import { CustomerPortal } from "@commet/next";
import { withAuth } from "@workos-inc/authkit-nextjs";
import { NextRequest } from "next/server";

const apiKey = process.env.COMMET_API_KEY!;
const env = process.env.COMMET_ENVIRONMENT as "sandbox" | "production" | undefined;
const environment = env === "production" ? "production" : "sandbox";

export const GET = CustomerPortal({
  apiKey,
  environment,
  getCustomerId: async (req: NextRequest) => {
    try {
      const session = await withAuth({ ensureSignedIn: true });
      return session?.organizationId ?? null;
    } catch {
      return null;
    }
  },
});
