import { useEffect, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { AdminFrame } from "@/components/admin/AdminFrame";
import { AdminGuard } from "@/components/admin/AdminGuard";
import { PlatformOnly, StatusPill, TierPill } from "@/components/admin/PlatformBits";
import { fmtDate, fmtDateTime, fmtInt } from "@/lib/admin/client/format";
import { adminApi, type UserListParams } from "@/lib/admin/client/api";
import { EventApiError } from "@/lib/events/client/api";

export const Route = createFileRoute("/admin/users/")({
  head: () => ({
    meta: [{ title: "Users · Fashley Admin" }, { name: "robots", content: "noindex" }],
  }),
  component: UsersPage,
});

const PAGE = 25;

function UsersPage() {
  return (
    <AdminGuard>
      {(role) =>
        role === "platform_admin" ? (
          <AdminFrame title="Users & plans">
            <div className="admin-page-title">
              <h1>Users & plans</h1>
            </div>
            <p className="admin-page-sub">
              Every Fashley account, its plan, credits and generation activity. Open a user to
              change their plan, adjust credits or disable the account.
            </p>
            <UsersTable />
          </AdminFrame>
        ) : (
          <PlatformOnly />
        )
      }
    </AdminGuard>
  );
}

function UsersTable() {
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [plan, setPlan] = useState<NonNullable<UserListParams["plan"]>>("all");
  const [status, setStatus] = useState<NonNullable<UserListParams["status"]>>("all");
  const [offset, setOffset] = useState(0);

  useEffect(() => {
    const t = setTimeout(() => {
      setQ(search.trim());
      setOffset(0);
    }, 250);
    return () => clearTimeout(t);
  }, [search]);

  const users = useQuery({
    queryKey: ["admin-users", q, plan, status, offset],
    queryFn: () => adminApi.users({ q, plan, status, limit: PAGE, offset }),
    placeholderData: keepPreviousData,
  });

  return (
    <>
      <div className="admin-toolbar">
        <input
          className="admin-search"
          type="search"
          placeholder="Search email or user id"
          aria-label="Search users"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        {(["all", "free", "pro"] as const).map((p) => (
          <button
            key={p}
            className="admin-chip"
            data-on={plan === p}
            aria-pressed={plan === p}
            onClick={() => {
              setPlan(p);
              setOffset(0);
            }}
          >
            {p === "all" ? "All plans" : p === "pro" ? "Pro" : "Free"}
          </button>
        ))}
        <span aria-hidden="true" className="admin-cell-muted">
          ·
        </span>
        {(["all", "active", "disabled"] as const).map((s) => (
          <button
            key={s}
            className="admin-chip"
            data-on={status === s}
            aria-pressed={status === s}
            onClick={() => {
              setStatus(s);
              setOffset(0);
            }}
          >
            {s === "all" ? "Any status" : s === "active" ? "Active" : "Disabled"}
          </button>
        ))}
      </div>

      {users.isPending ? (
        <p className="admin-empty" role="status">
          Loading users…
        </p>
      ) : users.isError ? (
        <div className="admin-empty">
          <p>
            {users.error instanceof EventApiError
              ? users.error.failure.message
              : "Users could not load."}
          </p>
          <button className="admin-button mt-3" onClick={() => void users.refetch()}>
            Try again
          </button>
        </div>
      ) : users.data.items.length === 0 ? (
        <p className="admin-empty">No users match these filters.</p>
      ) : (
        <>
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead>
                <tr>
                  <th scope="col">User</th>
                  <th scope="col">Plan</th>
                  <th scope="col">Status</th>
                  <th scope="col" className="admin-num">
                    Credits
                  </th>
                  <th scope="col" className="admin-num">
                    Generations
                  </th>
                  <th scope="col" className="admin-num">
                    Saved
                  </th>
                  <th scope="col">Last generation</th>
                  <th scope="col">Joined</th>
                </tr>
              </thead>
              <tbody>
                {users.data.items.map((u) => (
                  <tr key={u.id}>
                    <td>
                      <Link
                        className="admin-cell-title"
                        to="/admin/users/$userId"
                        params={{ userId: u.id }}
                      >
                        <span className="admin-cell-title-mark" aria-hidden="true">
                          {(u.email ?? "?").slice(0, 1).toUpperCase()}
                        </span>
                        {u.email ?? <span className="admin-cell-muted">No verified email</span>}
                      </Link>
                    </td>
                    <td>
                      <TierPill tier={u.tier} />
                    </td>
                    <td>
                      <StatusPill status={u.status} />
                    </td>
                    <td className="admin-num">{fmtInt(u.credits.available)}</td>
                    <td className="admin-num">{fmtInt(u.generations)}</td>
                    <td className="admin-num">{fmtInt(u.savedDesigns)}</td>
                    <td className="admin-cell-muted">{fmtDateTime(u.lastGenerationAt)}</td>
                    <td className="admin-cell-muted">{fmtDate(u.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="admin-pager">
            <span>
              {offset + 1}–{offset + users.data.items.length} of {fmtInt(users.data.total)}
            </span>
            <button
              className="admin-button"
              disabled={offset === 0}
              onClick={() => setOffset(Math.max(0, offset - PAGE))}
            >
              Previous
            </button>
            <button
              className="admin-button"
              disabled={offset + PAGE >= users.data.total}
              onClick={() => setOffset(offset + PAGE)}
            >
              Next
            </button>
          </div>
        </>
      )}
    </>
  );
}
