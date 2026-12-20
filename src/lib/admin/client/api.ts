import { call } from "@/lib/events/client/api";
import type {
  AdjustCreditsInput,
  AdminUser,
  ProviderUsage,
  SetPlanInput,
  adminOverview,
  adminSettings,
  userDetail,
} from "@/lib/admin/server/admin";
import type { GenerationSettings, PricingSettings } from "@/lib/admin/server/platform";
import type { CreateReferenceInput, StyleReference } from "@/lib/admin/server/styles";
export type { StyleReference };

export type AdminOverview = Awaited<ReturnType<typeof adminOverview>>;
export type AdminSettings = Awaited<ReturnType<typeof adminSettings>>;
export type AdminUserDetail = Awaited<ReturnType<typeof userDetail>>;
export type { AdminUser, ProviderUsage };

export interface UserListParams {
  q?: string;
  plan?: "all" | "free" | "pro";
  status?: "all" | "active" | "disabled" | "deletion_pending";
  limit?: number;
  offset?: number;
}

function qs(params: object) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "" && value !== null) search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}

const base = "/api/admin/platform";
const user = (id: string) => `${base}/users/${encodeURIComponent(id)}`;

const style = (id: string) => `${base}/styles/${encodeURIComponent(id)}`;

export const styleApi = {
  list: () => call<StyleReference[]>(`${base}/styles`),
  create: (input: CreateReferenceInput) =>
    call<StyleReference>(`${base}/styles`, { method: "POST", body: input }),
  update: (id: string, input: { active?: boolean; label?: string }) =>
    call<StyleReference>(style(id), { method: "PATCH", body: input }),
  remove: (id: string) => call<{ deleted: true }>(style(id), { method: "DELETE" }),
};

export const adminApi = {
  overview: (days: number) => call<AdminOverview>(`${base}/overview${qs({ days })}`),
  usage: () => call<ProviderUsage>(`${base}/usage`),
  users: (params: UserListParams) =>
    call<{ total: number; items: AdminUser[] }>(`${base}/users${qs(params)}`),
  user: (id: string) => call<AdminUserDetail>(user(id)),
  setPlan: (id: string, body: SetPlanInput) =>
    call<AdminUserDetail>(`${user(id)}/plan`, { method: "POST", body }),
  adjustCredits: (id: string, body: AdjustCreditsInput) =>
    call<AdminUserDetail>(`${user(id)}/credits`, { method: "POST", body }),
  setStatus: (id: string, body: { status: "active" | "disabled"; reason?: string }) =>
    call<AdminUserDetail>(`${user(id)}/status`, { method: "POST", body }),
  settings: () => call<AdminSettings>(`${base}/settings`),
  updateSettings: (body: { generation?: GenerationSettings; pricing?: PricingSettings }) =>
    call<AdminSettings>(`${base}/settings`, { method: "PUT", body }),
};
