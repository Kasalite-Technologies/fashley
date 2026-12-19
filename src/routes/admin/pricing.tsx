import { useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AdminFrame } from "@/components/admin/AdminFrame";
import { AdminGuard } from "@/components/admin/AdminGuard";
import { PlatformOnly } from "@/components/admin/PlatformBits";
import { fmtPct, fmtUsd } from "@/lib/admin/client/format";
import { adminApi, type AdminSettings } from "@/lib/admin/client/api";
import { EventApiError } from "@/lib/events/client/api";
import type { GenerationSettings, PricingSettings } from "@/lib/admin/server/platform";

export const Route = createFileRoute("/admin/pricing")({
  head: () => ({
    meta: [{ title: "Pricing · Fashley Admin" }, { name: "robots", content: "noindex" }],
  }),
  component: PricingPage,
});

/** Paystack Ghana local card / MoMo fee, and headroom for retried images. */
const PAYMENT_FEE = 0.0195;
const RETRY_HEADROOM = 1.1;
const CEILING = { free: 3, pro: 4 } as const;

function failure(e: unknown) {
  return e instanceof EventApiError ? e.failure.message : "That could not be saved.";
}

function PricingPage() {
  return (
    <AdminGuard>
      {(role) =>
        role === "platform_admin" ? (
          <AdminFrame title="Pricing & generation">
            <div className="admin-page-title">
              <h1>Pricing & generation</h1>
            </div>
            <p className="admin-page-sub">
              Which image model each plan uses, how many designs a generation may ask for, and the
              prices customers will see. Changes apply to the next generation and are kept in the
              activity log.
            </p>
            <SettingsEditor />
          </AdminFrame>
        ) : (
          <PlatformOnly />
        )
      }
    </AdminGuard>
  );
}

function SettingsEditor() {
  const settings = useQuery({ queryKey: ["admin-settings"], queryFn: () => adminApi.settings() });
  if (settings.isPending)
    return (
      <p className="admin-empty" role="status">
        Loading settings…
      </p>
    );
  if (settings.isError)
    return (
      <div className="admin-empty">
        <p>{failure(settings.error)}</p>
        <button className="admin-button mt-3" onClick={() => void settings.refetch()}>
          Try again
        </button>
      </div>
    );
  return <Editor initial={settings.data} />;
}

function Editor({ initial }: { initial: AdminSettings }) {
  const queryClient = useQueryClient();
  const [generation, setGeneration] = useState<GenerationSettings>(initial.generation);
  const [pricing, setPricing] = useState<PricingSettings>(initial.pricing);
  const [rate, setRate] = useState(12);
  const [busy, setBusy] = useState<"" | "generation" | "pricing">("");
  useEffect(() => {
    setGeneration(initial.generation);
    setPricing(initial.pricing);
  }, [initial]);

  const costOf = (model: string) =>
    initial.models.find((m) => m.id === model)?.costPerDesignUsd ?? 0;
  const proCostLocal = costOf(generation.pro.model) * rate * RETRY_HEADROOM;
  const margin = (price: number, cost: number) =>
    price > 0 ? (price * (1 - PAYMENT_FEE) - cost) / price : 0;
  const cur = pricing.currency;
  const money = (n: number) => `${cur} ${n.toFixed(2)}`;

  async function save(part: "generation" | "pricing") {
    setBusy(part);
    try {
      const next = await adminApi.updateSettings(
        part === "generation" ? { generation } : { pricing },
      );
      queryClient.setQueryData(["admin-settings"], next);
      toast.success(part === "generation" ? "Generation settings saved" : "Prices saved");
    } catch (e) {
      toast.error(failure(e));
    } finally {
      setBusy("");
    }
  }

  return (
    <>
      <h2 className="admin-h2">Generation</h2>
      <div className="admin-table-wrap">
        <table className="admin-table">
          <thead>
            <tr>
              <th scope="col">Plan</th>
              <th scope="col">Image model</th>
              <th scope="col">Designs per generation</th>
              <th scope="col" className="admin-num">
                Cost per design
              </th>
              <th scope="col" className="admin-num">
                Cost of a full generation
              </th>
            </tr>
          </thead>
          <tbody>
            {(["free", "pro"] as const).map((tier) => {
              const t = generation[tier];
              return (
                <tr key={tier}>
                  <td>{tier === "pro" ? "Pro" : "Free"}</td>
                  <td>
                    <select
                      className="admin-search"
                      aria-label={`${tier} model`}
                      value={t.model}
                      onChange={(e) =>
                        setGeneration({
                          ...generation,
                          [tier]: { ...t, model: e.target.value as typeof t.model },
                        })
                      }
                    >
                      {initial.models.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label} ({fmtUsd(m.costPerDesignUsd, 3)})
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <select
                      className="admin-search"
                      style={{ minWidth: 90 }}
                      aria-label={`${tier} designs per generation`}
                      value={t.maxDesigns}
                      onChange={(e) =>
                        setGeneration({
                          ...generation,
                          [tier]: { ...t, maxDesigns: Number(e.target.value) },
                        })
                      }
                    >
                      {Array.from({ length: CEILING[tier] }, (_, i) => i + 1).map((n) => (
                        <option key={n} value={n}>
                          Up to {n}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="admin-num">{fmtUsd(costOf(t.model), 3)}</td>
                  <td className="admin-num">{fmtUsd(costOf(t.model) * t.maxDesigns, 3)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="mt-3 flex gap-2">
        <button
          className="admin-button"
          data-variant="primary"
          disabled={busy !== ""}
          onClick={() => void save("generation")}
        >
          {busy === "generation" ? "Saving…" : "Save generation settings"}
        </button>
        <button className="admin-button" onClick={() => setGeneration(initial.defaults.generation)}>
          Reset to defaults
        </button>
      </div>

      <h2 className="admin-h2">Prices</h2>
      <p className="admin-note">
        Margins are worst case: every credit spent on the Pro model (
        {fmtUsd(costOf(generation.pro.model), 3)} a design), 10% extra for retried images, and
        Paystack's 1.95% fee. Exchange rate for this preview only:{" "}
        <input
          className="admin-search"
          style={{ minWidth: 0, width: 70, display: "inline-block" }}
          aria-label="US dollar exchange rate"
          inputMode="decimal"
          value={rate}
          onChange={(e) => setRate(Number(e.target.value) || 0)}
        />{" "}
        {cur} per $1.
      </p>

      <label
        className="admin-note mt-4"
        style={{ display: "flex", gap: 10, alignItems: "flex-start", cursor: "pointer" }}
      >
        <input
          type="checkbox"
          checked={pricing.purchasesEnabled}
          onChange={(e) => setPricing({ ...pricing, purchasesEnabled: e.target.checked })}
          style={{ marginTop: 3 }}
        />
        <span>
          <strong style={{ color: "var(--ad-ink)" }}>Open purchases</strong>
          <br />
          Customers can buy Pro and credit packs through Paystack. Needs the Paystack secret key on
          the site and the webhook set in your Paystack dashboard. Save prices to apply.
        </span>
      </label>

      <div className="admin-form-row mt-4">
        <label className="admin-field">
          <span>Currency</span>
          <select
            value={pricing.currency}
            onChange={(e) =>
              setPricing({ ...pricing, currency: e.target.value as PricingSettings["currency"] })
            }
          >
            <option value="GHS">GHS</option>
            <option value="NGN">NGN</option>
            <option value="USD">USD</option>
          </select>
        </label>
        <NumberField
          label="Free generations per account"
          value={pricing.freeGenerations}
          onChange={(n) => setPricing({ ...pricing, freeGenerations: n })}
        />
        <NumberField
          label={`Pro monthly price (${cur})`}
          value={pricing.proMonthlyPrice}
          decimals
          onChange={(n) => setPricing({ ...pricing, proMonthlyPrice: n })}
        />
        <NumberField
          label={`Pro yearly price (${cur})`}
          value={pricing.proYearlyPrice}
          decimals
          onChange={(n) => setPricing({ ...pricing, proYearlyPrice: n })}
        />
        <NumberField
          label="Pro designs per month"
          value={pricing.proMonthlyDesigns}
          onChange={(n) => setPricing({ ...pricing, proMonthlyDesigns: n })}
        />
        <NumberField
          label="Credits per Pro design (top-ups)"
          value={pricing.proDesignCredits}
          onChange={(n) => setPricing({ ...pricing, proDesignCredits: Math.max(1, n) })}
        />
      </div>
      <p className="admin-cell-muted" style={{ fontSize: 12.5 }}>
        Pro monthly: {pricing.proMonthlyDesigns} designs cost up to{" "}
        {money(pricing.proMonthlyDesigns * proCostLocal)}, margin{" "}
        <strong>
          {fmtPct(margin(pricing.proMonthlyPrice, pricing.proMonthlyDesigns * proCostLocal))}
        </strong>
        . Yearly: margin{" "}
        <strong>
          {fmtPct(margin(pricing.proYearlyPrice, pricing.proMonthlyDesigns * 12 * proCostLocal))}
        </strong>
        .
      </p>

      <h3 className="admin-h2" style={{ fontSize: 13 }}>
        Credit packs
      </h3>
      <div className="admin-table-wrap">
        <table className="admin-table">
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Credits</th>
              <th scope="col">Price ({cur})</th>
              <th scope="col" className="admin-num">
                Per credit
              </th>
              <th scope="col" className="admin-num">
                Worst-case margin
              </th>
              <th scope="col">
                <span className="admin-sr-only">Remove</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {pricing.creditPacks.map((p, i) => {
              const update = (patch: Partial<typeof p>) =>
                setPricing({
                  ...pricing,
                  creditPacks: pricing.creditPacks.map((x, j) =>
                    j === i ? { ...x, ...patch } : x,
                  ),
                });
              const cost = (p.credits / pricing.proDesignCredits) * proCostLocal;
              return (
                <tr key={i}>
                  <td>
                    <input
                      className="admin-search"
                      style={{ minWidth: 0, width: 130 }}
                      aria-label="Pack name"
                      value={p.name}
                      onChange={(e) =>
                        update({
                          name: e.target.value,
                          id:
                            e.target.value
                              .toLowerCase()
                              .replace(/[^a-z0-9]+/g, "-")
                              .replace(/^-|-$/g, "")
                              .slice(0, 32) || `pack-${i + 1}`,
                        })
                      }
                    />
                  </td>
                  <td>
                    <input
                      className="admin-search"
                      style={{ minWidth: 0, width: 90 }}
                      aria-label="Credits"
                      inputMode="numeric"
                      value={p.credits}
                      onChange={(e) => update({ credits: Number(e.target.value) || 0 })}
                    />
                  </td>
                  <td>
                    <input
                      className="admin-search"
                      style={{ minWidth: 0, width: 90 }}
                      aria-label="Price"
                      inputMode="decimal"
                      value={p.price}
                      onChange={(e) => update({ price: Number(e.target.value) || 0 })}
                    />
                  </td>
                  <td className="admin-num">{p.credits > 0 ? money(p.price / p.credits) : "—"}</td>
                  <td className="admin-num">{fmtPct(margin(p.price, cost))}</td>
                  <td>
                    <button
                      className="admin-button"
                      onClick={() =>
                        setPricing({
                          ...pricing,
                          creditPacks: pricing.creditPacks.filter((_, j) => j !== i),
                        })
                      }
                    >
                      Remove
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          className="admin-button"
          disabled={pricing.creditPacks.length >= 8}
          onClick={() =>
            setPricing({
              ...pricing,
              creditPacks: [
                ...pricing.creditPacks,
                {
                  id: `pack-${pricing.creditPacks.length + 1}`,
                  name: "New pack",
                  credits: 10,
                  price: 10,
                },
              ],
            })
          }
        >
          Add pack
        </button>
        <button
          className="admin-button"
          data-variant="primary"
          disabled={busy !== ""}
          onClick={() => void save("pricing")}
        >
          {busy === "pricing" ? "Saving…" : "Save prices"}
        </button>
        <button className="admin-button" onClick={() => setPricing(initial.defaults.pricing)}>
          Reset to defaults
        </button>
      </div>
      <p className="admin-cell-muted mt-3" style={{ fontSize: 12.5 }}>
        Customers see these prices on their Plan & credits page. Changes apply to new checkouts
        only.
      </p>
    </>
  );
}

function NumberField({
  label,
  value,
  onChange,
  decimals = false,
}: {
  label: string;
  value: number;
  onChange: (n: number) => void;
  decimals?: boolean;
}) {
  return (
    <label className="admin-field">
      <span>{label}</span>
      <input
        inputMode={decimals ? "decimal" : "numeric"}
        value={value}
        onChange={(e) => {
          const n = decimals ? Number(e.target.value) : Number.parseInt(e.target.value, 10);
          onChange(Number.isFinite(n) ? n : 0);
        }}
      />
    </label>
  );
}
