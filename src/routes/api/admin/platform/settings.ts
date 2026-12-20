import { createFileRoute } from "@tanstack/react-router";
import { eventsHandlers } from "@/lib/events/server/http";

export const Route = createFileRoute("/api/admin/platform/settings")({
  server: {
    handlers: {
      GET: async ({ request }) => eventsHandlers().platformSettings(request),
      PUT: async ({ request }) => eventsHandlers().platformUpdateSettings(request),
    },
  },
});
