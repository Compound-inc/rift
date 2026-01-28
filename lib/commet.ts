import { Commet } from "@commet/node";

const env = process.env.COMMET_ENVIRONMENT as "sandbox" | "production" | undefined;
const environment = env === "production" ? "production" : "sandbox";

export const commet = new Commet({
  apiKey: process.env.COMMET_API_KEY!,
  environment,
});
