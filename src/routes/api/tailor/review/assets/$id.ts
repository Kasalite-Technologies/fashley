import { createFileRoute } from "@tanstack/react-router";
import { handlersFromEnv } from "@/lib/tailor/server/http";
export const Route = createFileRoute("/api/tailor/review/assets/$id")({
  server: {
    handlers: {
      GET: async ({ request, params }) => handlersFromEnv().reviewAssetContent(request, params.id),
    },
  },
});
