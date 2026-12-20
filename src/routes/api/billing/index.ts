import { createFileRoute } from "@tanstack/react-router";
import { billingHandlers } from "@/lib/billing/server/http";

export const Route = createFileRoute("/api/billing/")({
  server: {
    handlers: {
      GET: async ({ request }) => billingHandlers().summary(request),
    },
  },
});
