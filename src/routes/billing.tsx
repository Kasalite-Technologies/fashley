import { useEffect, useRef, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@clerk/tanstack-react-start";
import { Check, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { StudioShell } from "@/components/StudioShell";
import { SiteHeader } from "@/components/SiteHeader";
import { TailorSignInPanel, clerkConfigured } from "@/components/tailor/TailorClerk";
import { BillingError, useBillingApi, type BillingSummary } from "@/lib/billing/client/api";

export const Route = createFileRoute("/billing")({
  validateSearch: z.object({
    reference: z.string().optional(),
    trxref: z.string().optional(),
  }),
  head: () => ({
    meta: [{ title: "Plan & credits | Fashley" }, { name: "robots", content: "noindex" }],
  }),
  component: BillingRoute,
});

function BillingRoute() {
  if (!clerkConfigured)
    return (
      <div className="min-h-screen">
        <SiteHeader />
        <main className="mx-auto max-w-md px-5 py-12">
          <TailorSignInPanel redirectTo="/billing" />
        </main>
      </div>
    );
  return <BillingGate />;
}

function BillingGate() {
  const { isLoaded, isSignedIn } = useAuth();
  if (!isLoaded)
    return (
      <div className="min-h-screen">
        <SiteHeader />
        <main className="mx-auto max-w-5xl px-5 py-12" role="status">
          Loading your plan…
        </main>
      </div>
    );
  if (!isSignedIn)
    return (
      <div className="min-h-screen">
        <SiteHeader />
        <main className="mx-auto max-w-md px-5 py-12">
          <TailorSignInPanel redirectTo="/billing" />
        </main>
      </div>
    );
  return (
    <StudioShell title="Plan & credits">
      <Billing />
    </StudioShell>
  );
}

const money = (currency: string, n: number) =>
  `${currency === "GHS" ? "GH₵" : currency === "NGN" ? "₦" : "$"}${n.toLocaleString("en-GB", {
    minimumFractionDigits: n % 1 ? 2 : 0,
    maximumFractionDigits: 2,
  })}`;
const date = (iso: string) =>
  new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });

function Billing() {
  const api = useBillingApi();
  const queryClient = useQueryClient();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const summary = useQuery({ queryKey: ["billing"], queryFn: () => api.summary() });
  const [busy, setBusy] = useState("");
  const [confirming, setConfirming] = useState(false);
  const confirmedRef = useRef("");

  // Back from Paystack: confirm the payment with the server, which verifies
  // it with Paystack before granting anything.
  const returned = search.reference ?? search.trxref;
  useEffect(() => {
    if (!returned || confirmedRef.current === returned) return;
    confirmedRef.current = returned;
    setConfirming(true);
    void (async () => {
      try {
        let result = await api.confirm(returned);
        // Mobile Money can take a few seconds to settle.
        for (let i = 0; i < 4 && result.state === "pending"; i++) {
          await new Promise((r) => setTimeout(r, 3000));
          result = await api.confirm(returned);
        }
        if (result.state === "paid")
          toast.success(
            result.item === "credits"
              ? `${result.credits} credits added to your account`
              : "Fashley Pro is active. Enjoy!",
          );
        else if (result.state === "pending")
          toast.message(
            "Your payment is still processing. It will be added automatically once it completes.",
          );
        else toast.error(result.reason);
      } catch (e) {
        toast.error(e instanceof BillingError ? e.message : "We couldn't confirm that payment.");
      } finally {
        setConfirming(false);
        await queryClient.invalidateQueries({ queryKey: ["billing"] });
        void navigate({ search: {}, replace: true });
      }
    })();
  }, [returned, api, navigate, queryClient]);

  async function buy(item: string) {
    setBusy(item);
    try {
      const { url } = await api.checkout(item);
      window.location.assign(url);
    } catch (e) {
      toast.error(e instanceof BillingError ? e.message : "Checkout could not start.");
      setBusy("");
    }
  }

  if (summary.isPending)
    return (
      <p className="py-8 text-sm text-muted-foreground" role="status">
        Loading your plan…
      </p>
    );
  if (summary.isError)
    return (
      <div className="py-8">
        <p>Your plan could not load.</p>
        <Button className="mt-3" variant="outline" onClick={() => void summary.refetch()}>
          Try again
        </Button>
      </div>
    );

  const s = summary.data;
  return (
    <div className="mx-auto max-w-4xl space-y-8 pb-12">
      {confirming && (
        <p
          className="flex items-center gap-2 rounded-xl border bg-muted/40 px-4 py-3 text-sm"
          role="status"
        >
          <Loader2 className="h-4 w-4 animate-spin" /> Confirming your payment with Paystack…
        </p>
      )}
      <CurrentPlan s={s} />
      {!s.purchasesOpen && (
        <p className="rounded-xl border bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
          Payments open soon. You can keep using your free generations and any credits you have.
        </p>
      )}
      <ProPlans s={s} busy={busy} onBuy={buy} />
      <CreditPacks s={s} busy={busy} onBuy={buy} />
      {s.payments.length > 0 && <History s={s} />}
      <p className="text-xs text-muted-foreground">
        Payments are processed securely by Paystack (Mobile Money or card). Pro is paid in advance
        and does not renew automatically. See our{" "}
        <Link to="/terms" className="underline">
          terms
        </Link>
        .
      </p>
    </div>
  );
}

function CurrentPlan({ s }: { s: BillingSummary }) {
  const u = s.usage;
  return (
    <section className="rounded-2xl border p-5">
      <p className="text-sm text-muted-foreground">Your plan</p>
      <h2 className="mt-1 text-2xl font-semibold tracking-tight">
        {u.tier === "pro" ? "Fashley Pro" : "Free"}
      </h2>
      <dl className="mt-4 grid gap-4 sm:grid-cols-3">
        {u.tier === "pro" ? (
          <>
            <Stat
              label="Pro designs left"
              value={`${u.proDesignsLeft} of ${s.pricing.proMonthlyDesigns}`}
              hint="Counted over the last 30 days"
            />
            <Stat
              label="Pro until"
              value={s.proUntil ? date(s.proUntil) : "No end date"}
              hint="Buy again any time to extend"
            />
          </>
        ) : (
          <Stat
            label="Free generations left"
            value={`${u.freeGenerationsLeft} of ${s.pricing.freeGenerations}`}
            hint={`Up to ${u.maxDesigns} designs each`}
          />
        )}
        <Stat
          label="Credits"
          value={String(u.creditsAvailable)}
          hint={`${u.creditsPerDesign} credit${u.creditsPerDesign === 1 ? "" : "s"} per design after your allowance`}
        />
      </dl>
    </section>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div>
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-lg font-semibold tabular-nums">{value}</dd>
      <dd className="text-xs text-muted-foreground">{hint}</dd>
    </div>
  );
}

function ProPlans({
  s,
  busy,
  onBuy,
}: {
  s: BillingSummary;
  busy: string;
  onBuy: (item: string) => void;
}) {
  const p = s.pricing;
  const perks = [
    "Our best image model for sharper, truer-to-fabric designs",
    "Up to 3 designs per generation",
    `${p.proMonthlyDesigns} designs every 30 days`,
    `Extra designs from credits (${p.proDesignCredits} per design)`,
  ];
  const yearlySaving = Math.max(0, p.proMonthlyPrice * 12 - p.proYearlyPrice);
  return (
    <section>
      <h2 className="text-lg font-semibold tracking-tight">Fashley Pro</h2>
      <ul className="mt-3 grid gap-1.5 text-sm sm:grid-cols-2">
        {perks.map((perk) => (
          <li key={perk} className="flex gap-2">
            <Check className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> {perk}
          </li>
        ))}
      </ul>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <Offer
          title="1 month"
          price={money(p.currency, p.proMonthlyPrice)}
          note="30 days of Pro"
          action={s.usage.tier === "pro" ? "Add a month" : "Go Pro"}
          disabled={!s.purchasesOpen || Boolean(busy)}
          busy={busy === "pro_monthly"}
          onClick={() => onBuy("pro_monthly")}
        />
        <Offer
          title="1 year"
          price={money(p.currency, p.proYearlyPrice)}
          note={yearlySaving > 0 ? `Save ${money(p.currency, yearlySaving)}` : "365 days of Pro"}
          action={s.usage.tier === "pro" ? "Add a year" : "Go Pro yearly"}
          disabled={!s.purchasesOpen || Boolean(busy)}
          busy={busy === "pro_yearly"}
          onClick={() => onBuy("pro_yearly")}
        />
      </div>
    </section>
  );
}

function CreditPacks({
  s,
  busy,
  onBuy,
}: {
  s: BillingSummary;
  busy: string;
  onBuy: (item: string) => void;
}) {
  if (s.pricing.creditPacks.length === 0) return null;
  return (
    <section>
      <h2 className="text-lg font-semibold tracking-tight">Credits</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Credits never expire. Free accounts use 1 credit per design once the free generations are
        used; Pro uses {s.pricing.proDesignCredits} per design beyond the monthly allowance. You
        aren't charged for designs that fail.
      </p>
      <div className="mt-4 grid gap-3 sm:grid-cols-3">
        {s.pricing.creditPacks.map((pack) => (
          <Offer
            key={pack.id}
            title={pack.name}
            price={money(s.pricing.currency, pack.price)}
            note={`${pack.credits} credits`}
            action="Buy credits"
            disabled={!s.purchasesOpen || Boolean(busy)}
            busy={busy === `pack:${pack.id}`}
            onClick={() => onBuy(`pack:${pack.id}`)}
          />
        ))}
      </div>
    </section>
  );
}

function Offer({
  title,
  price,
  note,
  action,
  disabled,
  busy,
  onClick,
}: {
  title: string;
  price: string;
  note: string;
  action: string;
  disabled: boolean;
  busy: boolean;
  onClick: () => void;
}) {
  return (
    <div className="flex flex-col rounded-2xl border p-4">
      <p className="text-sm text-muted-foreground">{title}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums">{price}</p>
      <p className="text-sm text-muted-foreground">{note}</p>
      <Button className="mt-4 rounded-full" disabled={disabled} onClick={onClick}>
        {busy ? (
          <>
            <Loader2 className="h-4 w-4 animate-spin" /> Opening Paystack…
          </>
        ) : (
          action
        )}
      </Button>
    </div>
  );
}

function History({ s }: { s: BillingSummary }) {
  return (
    <section>
      <h2 className="text-lg font-semibold tracking-tight">Payments</h2>
      <ul className="mt-3 divide-y rounded-2xl border text-sm">
        {s.payments.map((p) => (
          <li key={p.reference} className="flex flex-wrap justify-between gap-2 px-4 py-3">
            <span>{p.item}</span>
            <span className="text-muted-foreground">
              {money(p.currency, p.amount)} · {date(p.paidAt)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
