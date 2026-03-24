import Stripe from 'stripe';

let stripeClient: Stripe | null = null;

export const getStripe = (): Stripe => {
  if (stripeClient) {
    return stripeClient;
  }

  const apiKey = process.env.STRIPE_API_KEY;
  if (!apiKey) {
    throw new Error("Missing STRIPE_API_KEY");
  }

  stripeClient = new Stripe(apiKey);
  return stripeClient;
};

export const stripe = new Proxy({} as Stripe, {
  get(_target, prop) {
    return (getStripe() as any)[prop];
  },
});
