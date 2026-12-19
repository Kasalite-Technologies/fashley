import { useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { AdminFrame } from "@/components/admin/AdminFrame";
import { AdminGuard } from "@/components/admin/AdminGuard";
import { DailyBars, StatGrid, StatTile } from "@/components/admin/PlatformBits";
import { fmtInt, fmtPct, fmtUsd } from "@/lib/admin/client/format";
import { adminApi } from "@/lib/admin/client/api";
import { EventApiError } from "@/lib/events/client/api";

export const Route = createFileRoute("/admin/")({
  head: () => ({ meta: [{ title: "Fashley Admin" }, { name: "robots", content: "noindex" }] }),
  component: AdminHome,
});

function AdminHome() {
  return (
    <AdminGuard>
      {(role) =>
        role === "platform_admin" ? (
          <PlatformOverview />
        ) : (
          <AdminFrame title="Overview">
            <div className="admin-page-title">
              <h1>Fashley Admin</h1>
            </div>
            <p className="admin-page-sub">
              Events is your managed area. Open it to review submissions and run the directory.
            </p>
            <div className="mt-6">
              <a className="admin-button" data-variant="primary" href="/admin/events">
                Open events
              </a>
            </div>
          </AdminFrame>
        )
      }
    </AdminGuard>
  );
}

const RANGES = [7, 30, 90] as const;

function PlatformOverview() {
  const [days, setDays] = useState<(typeof RANGES)[number]>(30);
  const overview = useQuery({
    queryKey: ["admin-overview", days],
    queryFn: () => adminApi.overview(days),
  });
  const usage = useQuery({
    queryKey: ["admin-provider-usage"],
    queryFn: () => adminApi.usage(),
    retry: false,
  });

  return (
    <AdminFrame
      title="Overview"
      actions={
        <div className="admin-actions-grid" role="group" aria-label="Time range">
          {RANGES.map((r) => (
            <button
              key={r}
              className="admin-chip"
              data-on={days === r}
              aria-pressed={days === r}
              onClick={() => setDays(r)}
            >
              {r} days
            </button>
          ))}
        </div>
      }
    >
      <div className="admin-page-title">
        <h1>Overview</h1>
      </div>
      <p className="admin-page-sub">
        Users, generations and image spend for the last {days} days. Spend is estimated from each
        model's measured price; OpenRouter's own figure is shown beside it.
      </p>

      {overview.isPending ? (
        <p className="admin-empty" role="status">
          Loading analytics…
        </p>
      ) : overview.isError ? (
        <div className="admin-empty">
          <p>
            {overview.error instanceof EventApiError
              ? overview.error.failure.message
              : "Analytics could not load."}
          </p>
          <button className="admin-button mt-3" onClick={() => void overview.refetch()}>
            Try again
          </button>
        </div>
      ) : (
        <>
          <StatGrid>
            <StatTile
              label="Users"
              value={fmtInt(overview.data.kpis.users)}
              hint={`${fmtInt(overview.data.kpis.newUsers7d)} new in 7 days · ${fmtInt(overview.data.kpis.newUsers30d)} in 30`}
            />
            <StatTile
              label="Active users"
              value={fmtInt(overview.data.kpis.activeUsers30d)}
              hint={`${fmtInt(overview.data.kpis.activeUsers7d)} generated in the last 7 days`}
            />
            <StatTile
              label="Pro users"
              value={fmtInt(overview.data.kpis.proUsers)}
              hint={`${fmtInt(overview.data.kpis.users - overview.data.kpis.proUsers)} on free`}
            />
            <StatTile
              label="Generations"
              value={fmtInt(overview.data.kpis.generations)}
              hint={`${fmtInt(overview.data.byTier.free)} free · ${fmtInt(overview.data.byTier.pro)} Pro`}
            />
            <StatTile
              label="Designs delivered"
              value={fmtInt(overview.data.kpis.designsDelivered)}
              hint={`${fmtPct(overview.data.kpis.failureRate)} of requested designs failed`}
            />
            <StatTile
              label="Estimated spend"
              value={fmtUsd(overview.data.kpis.estimatedCostUsd)}
              hint={
                overview.data.kpis.designsDelivered > 0
                  ? `${fmtUsd(overview.data.kpis.estimatedCostUsd / overview.data.kpis.designsDelivered, 3)} per design`
                  : "No designs yet"
              }
            />
            <StatTile
              label="OpenRouter usage"
              value={
                usage.isSuccess
                  ? fmtUsd(usage.data.usageMonthlyUsd ?? usage.data.usageUsd)
                  : usage.isPending
                    ? "…"
                    : "—"
              }
              hint={
                usage.isSuccess
                  ? usage.data.limitRemainingUsd !== null
                    ? `This month · ${fmtUsd(usage.data.limitRemainingUsd)} left of ${fmtUsd(usage.data.limitUsd ?? 0)}`
                    : "This month · no key limit set"
                  : usage.isError
                    ? "Live usage unavailable"
                    : "Checking the key…"
              }
            />
            <StatTile
              label="Revenue"
              value={
                overview.data.revenue[0]
                  ? `${overview.data.revenue[0].currency} ${overview.data.revenue[0].amount.toLocaleString("en-GB", { maximumFractionDigits: 2 })}`
                  : "—"
              }
              hint={`${fmtInt(overview.data.kpis.payments)} Paystack payment${overview.data.kpis.payments === 1 ? "" : "s"}`}
            />
            <StatTile
              label="Saved designs"
              value={fmtInt(overview.data.kpis.savedDesigns)}
              hint={`${fmtInt(overview.data.kpis.projects)} tailor projects`}
            />
          </StatGrid>

          <div className="admin-charts">
            <DailyBars title="Sign-ups per day" data={overview.data.daily} dataKey="signups" />
            <DailyBars
              title="Designs delivered per day"
              data={overview.data.daily}
              dataKey="designs"
            />
            <DailyBars
              title="Estimated spend per day"
              data={overview.data.daily}
              dataKey="costUsd"
              decimals
              format={(n) => fmtUsd(n)}
            />
          </div>

          <h2 className="admin-h2">Models used</h2>
          {overview.data.byModel.length === 0 ? (
            <p className="admin-empty">No generations in this range yet.</p>
          ) : (
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th scope="col">Model</th>
                    <th scope="col" className="admin-num">
                      Designs
                    </th>
                    <th scope="col" className="admin-num">
                      Estimated spend
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {overview.data.byModel.map((m) => (
                    <tr key={m.model}>
                      <td>
                        {m.label}
                        <span className="admin-cell-muted"> · {m.model}</span>
                      </td>
                      <td className="admin-num">{fmtInt(m.designs)}</td>
                      <td className="admin-num">{fmtUsd(m.costUsd)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="mt-6">
            <Link className="admin-button" to="/admin/users">
              Manage users and plans
            </Link>
          </p>
        </>
      )}
    </AdminFrame>
  );
}
