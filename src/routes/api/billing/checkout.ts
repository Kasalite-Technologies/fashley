import { createFileRoute } from "@tanstack/react-router";
import { billingHandlers } from "@/lib/billing/server/http";

export const Route = createFileRoute("/api/billing/checkout")({
  server: {
    handlers: {
      POST: async ({ request }) => billingHandlers().checkout(request),
    },
  },
});
