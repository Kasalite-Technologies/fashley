import { createFileRoute } from "@tanstack/react-router";
import { createStyleLibraryHandlers } from "@/lib/admin/server/styles-http";

export const Route = createFileRoute("/api/admin/platform/styles/$styleId")({
  server: {
    handlers: {
      PATCH: async ({ request, params }) =>
        createStyleLibraryHandlers().update(request, params.styleId),
      DELETE: async ({ request, params }) =>
        createStyleLibraryHandlers().remove(request, params.styleId),
    },
  },
});
