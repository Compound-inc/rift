import { WorkOS } from "@workos-inc/node";

let workosClient: WorkOS | null = null;

export const getWorkos = (): WorkOS => {
  if (workosClient) {
    return workosClient;
  }

  const apiKey = process.env.WORKOS_API_KEY;
  if (!apiKey) {
    throw new Error("Missing WORKOS_API_KEY");
  }

  workosClient = new WorkOS(apiKey, {
    clientId: process.env.WORKOS_CLIENT_ID,
  });

  return workosClient;
};

export const workos = new Proxy({} as WorkOS, {
  get(_target, prop) {
    return (getWorkos() as any)[prop];
  },
});
