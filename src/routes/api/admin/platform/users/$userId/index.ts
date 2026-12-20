import { createFileRoute } from "@tanstack/react-router";
import { eventsHandlers } from "@/lib/events/server/http";

export const Route = createFileRoute("/api/admin/platform/users/$userId/")({
  server: {
    handlers: {
      GET: async ({ request, params }) => eventsHandlers().platformUser(request, params.userId),
    },
  },
});
