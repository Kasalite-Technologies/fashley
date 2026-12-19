import { createFileRoute } from "@tanstack/react-router";
import { eventsHandlers } from "@/lib/events/server/http";

export const Route = createFileRoute("/api/admin/platform/users/")({
  server: {
    handlers: {
      GET: async ({ request }) => eventsHandlers().platformUsers(request),
    },
  },
});
