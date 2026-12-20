import type { ReactNode } from "react";
import { AdminFrame } from "./AdminFrame";
import { fmtDate, fmtInt } from "@/lib/admin/client/format";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

export function StatGrid({ children }: { children: ReactNode }) {
  return <div className="admin-stats">{children}</div>;
}

export function StatTile({
  label,
  value,
  hint,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
}) {
  return (
    <div className="admin-stat">
      <p className="admin-stat-label">{label}</p>
      <p className="admin-stat-value">{value}</p>
      {hint ? <p className="admin-stat-hint">{hint}</p> : null}
    </div>
  );
}

/** One series per chart: no legend, the caption names it; hover shows the value. */
export function DailyBars<T extends { date: string }>({
  title,
  data,
  dataKey,
  format = fmtInt,
  decimals = false,
}: {
  title: string;
  data: T[];
  dataKey: keyof T & string;
  format?: (n: number) => string;
  decimals?: boolean;
}) {
  const total = data.reduce((sum, d) => sum + Number(d[dataKey] ?? 0), 0);
  return (
    <figure className="admin-chart">
      <figcaption>
        <span>{title}</span>
        <strong>{format(total)}</strong>
      </figcaption>
      <div style={{ height: 160 }}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart
            data={data}
            margin={{ top: 6, right: 4, bottom: 0, left: 0 }}
            barCategoryGap={2}
          >
            <CartesianGrid vertical={false} stroke="var(--ad-line)" />
            <XAxis
              dataKey="date"
              tickLine={false}
              axisLine={false}
              tick={{ fontSize: 11, fill: "var(--ad-faint)" }}
              tickFormatter={(d: string) => d.slice(5)}
              minTickGap={24}
            />
            <YAxis
              tickLine={false}
              axisLine={false}
              allowDecimals={decimals}
              width={44}
              tick={{ fontSize: 11, fill: "var(--ad-faint)" }}
              tickFormatter={(n: number) => format(n)}
            />
            <Tooltip
              cursor={{ fill: "var(--ad-hover)" }}
              contentStyle={{
                border: "1px solid var(--ad-line)",
                borderRadius: 6,
                fontSize: 12,
                color: "var(--ad-ink)",
              }}
              labelFormatter={(d) => fmtDate(String(d))}
              formatter={(v) => [format(Number(v)), title]}
            />
            <Bar dataKey={dataKey} fill="var(--ad-accent)" radius={[4, 4, 0, 0]} maxBarSize={18} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </figure>
  );
}

export function TierPill({ tier }: { tier: "free" | "pro" }) {
  return (
    <span className="admin-pill" data-tone={tier === "pro" ? "live" : "draft"}>
      {tier === "pro" ? "Pro" : "Free"}
    </span>
  );
}

export function StatusPill({ status }: { status: string }) {
  const tone = status === "active" ? "live" : status === "disabled" ? "stop" : "review";
  const label =
    status === "active" ? "Active" : status === "disabled" ? "Disabled" : "Deletion pending";
  return (
    <span className="admin-pill" data-tone={tone}>
      {label}
    </span>
  );
}

export function PlatformOnly() {
  return (
    <AdminFrame title="Restricted">
      <h1>Platform admins only</h1>
      <p className="admin-page-sub">Ask a platform admin if you need access to this area.</p>
    </AdminFrame>
  );
}
