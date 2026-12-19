import { createFileRoute } from "@tanstack/react-router";
import { eventsHandlers } from "@/lib/events/server/http";

export const Route = createFileRoute("/api/admin/platform/users/$userId/credits")({
  server: {
    handlers: {
      POST: async ({ request, params }) =>
        eventsHandlers().platformAdjustCredits(request, params.userId),
    },
  },
});
