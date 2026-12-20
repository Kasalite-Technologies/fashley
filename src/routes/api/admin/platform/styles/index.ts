import { createFileRoute } from "@tanstack/react-router";
import { createStyleLibraryHandlers } from "@/lib/admin/server/styles-http";

export const Route = createFileRoute("/api/admin/platform/styles/")({
  server: {
    handlers: {
      GET: async ({ request }) => createStyleLibraryHandlers().list(request),
      POST: async ({ request }) => createStyleLibraryHandlers().create(request),
    },
  },
});
