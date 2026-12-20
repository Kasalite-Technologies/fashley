import { createFileRoute } from "@tanstack/react-router";
import { billingHandlers } from "@/lib/billing/server/http";

export const Route = createFileRoute("/api/paystack/webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => billingHandlers().webhook(request),
    },
  },
});
