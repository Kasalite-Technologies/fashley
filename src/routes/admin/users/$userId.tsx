import { useState, type FormEvent } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AdminFrame } from "@/components/admin/AdminFrame";
import { AdminGuard } from "@/components/admin/AdminGuard";
import { PlatformOnly, StatusPill, TierPill } from "@/components/admin/PlatformBits";
import { fmtDate, fmtDateTime, fmtInt, fmtUsd } from "@/lib/admin/client/format";
import { adminApi, type AdminUserDetail } from "@/lib/admin/client/api";
import { EventApiError } from "@/lib/events/client/api";

export const Route = createFileRoute("/admin/users/$userId")({
  head: () => ({
    meta: [{ title: "User · Fashley Admin" }, { name: "robots", content: "noindex" }],
  }),
  component: UserPage,
});

function failure(e: unknown) {
  return e instanceof EventApiError ? e.failure.message : "That action failed.";
}

function UserPage() {
  const { userId } = Route.useParams();
  return (
    <AdminGuard>
      {(role) => (role === "platform_admin" ? <UserDetail userId={userId} /> : <PlatformOnly />)}
    </AdminGuard>
  );
}

function UserDetail({ userId }: { userId: string }) {
  const queryClient = useQueryClient();
  const detail = useQuery({
    queryKey: ["admin-user", userId],
    queryFn: () => adminApi.user(userId),
  });
  const onSaved = (next: AdminUserDetail) => {
    queryClient.setQueryData(["admin-user", userId], next);
    void queryClient.invalidateQueries({ queryKey: ["admin-users"] });
    void queryClient.invalidateQueries({ queryKey: ["admin-overview"] });
  };

  if (detail.isPending)
    return (
      <AdminFrame title="User">
        <p className="admin-empty" role="status">
          Loading user…
        </p>
      </AdminFrame>
    );
  if (detail.isError)
    return (
      <AdminFrame title="User">
        <div className="admin-empty">
          <p>{failure(detail.error)}</p>
          <Link className="admin-button mt-3" to="/admin/users">
            Back to users
          </Link>
        </div>
      </AdminFrame>
    );

  const d = detail.data;
  const u = d.user;
  return (
    <AdminFrame title={u.email ?? "User"}>
      <p>
        <Link className="admin-cell-muted" to="/admin/users">
          ← Users & plans
        </Link>
      </p>
      <div className="admin-page-title mt-2">
        <h1>{u.email ?? "No verified email"}</h1>
        <TierPill tier={u.tier} />
        <StatusPill status={u.status} />
      </div>
      <dl className="admin-props mt-4" style={{ maxWidth: 640 }}>
        <div className="admin-prop">
          <dt>User id</dt>
          <dd>
            <code>{u.id}</code>
          </dd>
        </div>
        <div className="admin-prop">
          <dt>Joined</dt>
          <dd>{fmtDate(u.createdAt)}</dd>
        </div>
        <div className="admin-prop">
          <dt>Plan</dt>
          <dd>
            {u.plan
              ? `${u.plan.plan === "pro" ? "Pro" : "Free"} · ${u.plan.status}${u.plan.currentPeriodEnd ? ` · until ${fmtDate(u.plan.currentPeriodEnd)}` : ""}`
              : "Free (no plan set)"}
            {d.planNote ? <span className="admin-cell-muted"> · {d.planNote}</span> : null}
          </dd>
        </div>
        <div className="admin-prop">
          <dt>Credits</dt>
          <dd>
            {fmtInt(u.credits.available)} available · {fmtInt(u.credits.balance)} balance
          </dd>
        </div>
        <div className="admin-prop">
          <dt>Activity</dt>
          <dd>
            {fmtInt(u.generations)} generations · {fmtInt(u.savedDesigns)} saved designs
          </dd>
        </div>
      </dl>

      <div className="admin-two-col mt-6">
        <PlanForm detail={d} onSaved={onSaved} />
        <CreditsForm detail={d} onSaved={onSaved} />
      </div>
      <StatusForm detail={d} onSaved={onSaved} />

      <h2 className="admin-h2">Generations</h2>
      {d.generations.length === 0 ? (
        <p className="admin-empty">No generations recorded yet.</p>
      ) : (
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th scope="col">When</th>
                <th scope="col">Where</th>
                <th scope="col">Tier</th>
                <th scope="col">Model</th>
                <th scope="col" className="admin-num">
                  Delivered
                </th>
                <th scope="col" className="admin-num">
                  Est. cost
                </th>
                <th scope="col" className="admin-num">
                  Time
                </th>
              </tr>
            </thead>
            <tbody>
              {d.generations.map((g) => (
                <tr key={g.id}>
                  <td className="admin-cell-muted">{fmtDateTime(g.createdAt)}</td>
                  <td>{g.surface === "studio" ? "Studio" : "Tailor"}</td>
                  <td>
                    <TierPill tier={g.tier === "pro" ? "pro" : "free"} />
                  </td>
                  <td className="admin-cell-muted">{g.model}</td>
                  <td className="admin-num">
                    {g.designsSucceeded} of {g.designsRequested}
                  </td>
                  <td className="admin-num">{fmtUsd(g.costUsd, 3)}</td>
                  <td className="admin-num">{(g.durationMs / 1000).toFixed(1)}s</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h2 className="admin-h2">Payments</h2>
      {d.payments.length === 0 ? (
        <p className="admin-empty">No payments.</p>
      ) : (
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th scope="col">When</th>
                <th scope="col">Item</th>
                <th scope="col">Status</th>
                <th scope="col">Method</th>
                <th scope="col">Reference</th>
                <th scope="col" className="admin-num">
                  Amount
                </th>
              </tr>
            </thead>
            <tbody>
              {d.payments.map((p) => (
                <tr key={p.reference}>
                  <td className="admin-cell-muted">{fmtDateTime(p.createdAt)}</td>
                  <td>{p.item}</td>
                  <td>
                    <span
                      className="admin-pill"
                      data-tone={
                        p.status === "paid" ? "live" : p.status === "failed" ? "stop" : "draft"
                      }
                    >
                      {p.status === "paid"
                        ? "Paid"
                        : p.status === "failed"
                          ? "Failed"
                          : "Not completed"}
                    </span>
                  </td>
                  <td className="admin-cell-muted">{p.channel?.replace(/_/g, " ") ?? "—"}</td>
                  <td className="admin-cell-muted">
                    <code>{p.reference}</code>
                  </td>
                  <td className="admin-num">
                    {p.currency} {p.amount.toFixed(2)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="admin-two-col">
        <div>
          <h2 className="admin-h2">Credit ledger</h2>
          {d.ledger.length === 0 ? (
            <p className="admin-empty">No credit movements.</p>
          ) : (
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th scope="col">When</th>
                    <th scope="col">Kind</th>
                    <th scope="col" className="admin-num">
                      Amount
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {d.ledger.map((l) => (
                    <tr key={l.id}>
                      <td className="admin-cell-muted">{fmtDateTime(l.createdAt)}</td>
                      <td>{ledgerLabel(l.kind, l.auditRef)}</td>
                      <td className="admin-num">{fmtInt(l.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        <div>
          <h2 className="admin-h2">Admin activity</h2>
          {d.activity.length === 0 ? (
            <p className="admin-empty">No admin changes to this account.</p>
          ) : (
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th scope="col">When</th>
                    <th scope="col">Change</th>
                    <th scope="col">By</th>
                  </tr>
                </thead>
                <tbody>
                  {d.activity.map((a) => (
                    <tr key={a.id}>
                      <td className="admin-cell-muted">{fmtDateTime(a.createdAt)}</td>
                      <td>{activityLabel(a.action, a.summary)}</td>
                      <td className="admin-cell-muted">{a.actorEmail ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      <h2 className="admin-h2">Saved designs</h2>
      {d.designs.length === 0 ? (
        <p className="admin-empty">No saved designs.</p>
      ) : (
        <ul className="admin-cell-muted" style={{ columns: 2, fontSize: 13 }}>
          {d.designs.map((s) => (
            <li key={s.id}>
              {s.kind} · {s.category} · {s.style} · {fmtDate(s.createdAt)}
            </li>
          ))}
        </ul>
      )}
    </AdminFrame>
  );
}

function ledgerLabel(kind: string, auditRef: string | null) {
  if (auditRef?.startsWith("fsh_")) return "Purchase";
  if (auditRef && kind === "pilot_grant") return "Admin grant";
  if (auditRef && kind === "debit") return "Admin removal";
  return (
    {
      pilot_grant: "Grant",
      legacy_import: "Imported",
      reserve: "Reserved",
      debit: "Spent",
      release: "Released",
    }[kind] ?? kind
  );
}

function activityLabel(action: string, summary: unknown) {
  const s = (summary ?? {}) as Record<string, unknown>;
  switch (action) {
    case "user.plan": {
      const to = (s["to"] ?? {}) as { plan?: string; status?: string };
      return `Plan set to ${to.plan === "pro" ? "Pro" : "Free"} (${to.status ?? "active"})`;
    }
    case "user.credits.grant":
      return `Granted ${String(s["amount"] ?? "")} credits: ${String(s["reason"] ?? "")}`;
    case "user.credits.remove":
      return `Removed ${String(s["amount"] ?? "")} credits: ${String(s["reason"] ?? "")}`;
    case "user.disable":
      return "Account disabled";
    case "user.enable":
      return "Account enabled";
    default:
      return action;
  }
}

function toDateInput(iso: string | null | undefined) {
  return iso ? iso.slice(0, 10) : "";
}

function PlanForm({
  detail,
  onSaved,
}: {
  detail: AdminUserDetail;
  onSaved: (d: AdminUserDetail) => void;
}) {
  const current = detail.user.plan;
  const [plan, setPlan] = useState<"free" | "pro">(current?.plan ?? "free");
  const [status, setStatus] = useState<"active" | "cancelled" | "expired">(
    current?.status ?? "active",
  );
  const [until, setUntil] = useState(toDateInput(current?.currentPeriodEnd));
  const [note, setNote] = useState(detail.planNote ?? "");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const next = await adminApi.setPlan(detail.user.id, {
        plan,
        status,
        // End of the chosen day, UTC.
        currentPeriodEnd: until ? new Date(`${until}T23:59:59Z`).toISOString() : null,
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      onSaved(next);
      toast.success("Plan saved");
    } catch (error) {
      toast.error(failure(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="admin-section" onSubmit={submit} style={{ marginTop: 0 }}>
      <h3>Plan</h3>
      <div className="admin-form-row">
        <label className="admin-field">
          <span>Plan</span>
          <select value={plan} onChange={(e) => setPlan(e.target.value as "free" | "pro")}>
            <option value="free">Free</option>
            <option value="pro">Pro</option>
          </select>
        </label>
        <label className="admin-field">
          <span>Status</span>
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value as "active" | "cancelled" | "expired")}
          >
            <option value="active">Active</option>
            <option value="cancelled">Cancelled (keeps Pro until the end date)</option>
            <option value="expired">Expired</option>
          </select>
        </label>
        <label className="admin-field">
          <span>Pro until (optional)</span>
          <input type="date" value={until} onChange={(e) => setUntil(e.target.value)} />
        </label>
      </div>
      <label className="admin-field">
        <span>Note</span>
        <input
          value={note}
          maxLength={500}
          placeholder="e.g. Paid by MoMo, ref 12345"
          onChange={(e) => setNote(e.target.value)}
        />
      </label>
      <button className="admin-button" data-variant="primary" disabled={busy}>
        {busy ? "Saving…" : "Save plan"}
      </button>
    </form>
  );
}

function CreditsForm({
  detail,
  onSaved,
}: {
  detail: AdminUserDetail;
  onSaved: (d: AdminUserDetail) => void;
}) {
  const [direction, setDirection] = useState<"grant" | "remove">("grant");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const n = Number.parseInt(amount, 10);
    if (!Number.isFinite(n) || n <= 0) {
      toast.error("Enter a whole number of credits.");
      return;
    }
    setBusy(true);
    try {
      const next = await adminApi.adjustCredits(detail.user.id, {
        delta: direction === "grant" ? n : -n,
        reason: reason.trim(),
      });
      onSaved(next);
      setAmount("");
      setReason("");
      toast.success(direction === "grant" ? "Credits granted" : "Credits removed");
    } catch (error) {
      toast.error(failure(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="admin-section" onSubmit={submit} style={{ marginTop: 0 }}>
      <h3>Credits</h3>
      <div className="admin-form-row">
        <label className="admin-field">
          <span>Action</span>
          <select
            value={direction}
            onChange={(e) => setDirection(e.target.value as "grant" | "remove")}
          >
            <option value="grant">Grant credits</option>
            <option value="remove">Remove credits</option>
          </select>
        </label>
        <label className="admin-field">
          <span>Amount</span>
          <input
            inputMode="numeric"
            value={amount}
            onChange={(e) => setAmount(e.target.value.replace(/\D/g, ""))}
            placeholder="25"
          />
        </label>
      </div>
      <label className="admin-field">
        <span>Reason (kept in the audit log)</span>
        <input
          value={reason}
          minLength={3}
          maxLength={300}
          required
          placeholder="e.g. Refund for failed generation"
          onChange={(e) => setReason(e.target.value)}
        />
      </label>
      <button className="admin-button" data-variant="primary" disabled={busy}>
        {busy ? "Saving…" : direction === "grant" ? "Grant credits" : "Remove credits"}
      </button>
    </form>
  );
}

function StatusForm({
  detail,
  onSaved,
}: {
  detail: AdminUserDetail;
  onSaved: (d: AdminUserDetail) => void;
}) {
  const [busy, setBusy] = useState(false);
  const disabled = detail.user.status === "disabled";
  if (detail.user.status === "deletion_pending") return null;

  async function toggle() {
    const confirmText = disabled
      ? "Enable this account again?"
      : "Disable this account? They will be signed out of every Fashley feature.";
    if (!window.confirm(confirmText)) return;
    setBusy(true);
    try {
      const next = await adminApi.setStatus(detail.user.id, {
        status: disabled ? "active" : "disabled",
      });
      onSaved(next);
      toast.success(disabled ? "Account enabled" : "Account disabled");
    } catch (error) {
      toast.error(failure(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="admin-section">
      <h3>Account</h3>
      <p className="admin-page-sub" style={{ marginTop: 0 }}>
        {disabled
          ? "This account is disabled and cannot use Fashley."
          : "Disabling blocks the account from every signed-in feature. It can be undone."}
      </p>
      <button
        className="admin-button mt-2"
        data-variant={disabled ? undefined : "danger"}
        disabled={busy}
        onClick={toggle}
      >
        {disabled ? "Enable account" : "Disable account"}
      </button>
    </div>
  );
}
