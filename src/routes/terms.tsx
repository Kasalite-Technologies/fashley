import { createFileRoute } from "@tanstack/react-router";
import { InfoPage } from "@/components/InfoPage";
export const Route = createFileRoute("/terms")({
  head: () => ({
    meta: [
      { title: "Terms of Service | Fashley" },
      {
        name: "description",
        content:
          "Read the terms for Fashley accounts and AI design ideas, including free generations, Fashley Pro, credits and payments.",
      },
      { property: "og:title", content: "Terms of Service | Fashley" },
      {
        property: "og:description",
        content:
          "Read the terms for Fashley accounts and AI design ideas, including free generations, Fashley Pro, credits and payments.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
    links: [{ rel: "canonical", href: "https://fashley.app/terms" }],
  }),
  component: () => (
    <InfoPage title="Terms of Service">
      <p>Last updated: 19 December 2026</p>
      <section>
        <h2>Using Fashley</h2>
        <p>
          By creating an account or using Fashley, you agree to these terms and our Privacy Policy.
          You must be at least 18. Give accurate account information and keep your sign-in details
          safe.
        </p>
      </section>
      <section>
        <h2>Your uploads and designs</h2>
        <p>
          Only upload images you own or have permission to use. You keep your rights in those
          images. You give Fashley and our service providers permission to process them to provide
          the service. Do not upload unlawful, abusive or infringing content, or sensitive personal
          information. Do not try to bypass security or misuse the service.
        </p>
      </section>
      <section>
        <h2>AI design limitations</h2>
        <p>
          Generated designs are ideas, not sewing patterns. They do not simulate fit or estimate how
          much fabric you need. Designs may contain errors or resemble other outputs. We cannot
          guarantee that a design is original, that you have exclusive rights to it, or that it can
          be made or suits your needs. Check with a tailor or craftsperson before making an outfit
          or accessory. Check the relevant rights before using a design commercially.
        </p>
      </section>
      <section>
        <h2>Free generations</h2>
        <p>
          Each account includes three free design generations. Each generation can make up to two
          designs. A generation only uses up a free one if at least one design is delivered.
        </p>
      </section>
      <section>
        <h2>Fashley Pro</h2>
        <p>
          Fashley Pro gives access to our higher-quality image model, up to three designs per
          generation, and a monthly allowance of designs counted over the last 30 days. Pro is
          bought in advance for one month (30 days) or one year (365 days). It does not renew
          automatically: buying again extends your current Pro period. The allowance and prices are
          shown on your Plan &amp; credits page before you pay.
        </p>
      </section>
      <section>
        <h2>Credits</h2>
        <p>
          Credits let you keep designing once your free generations or Pro allowance are used. A
          design uses one credit on the free plan, and more on Pro because it uses the
          higher-quality model; the exact number is shown before you generate. Credits are only
          charged for designs that are delivered. Credits do not expire, can only be used for
          Fashley designs, and are not cash. They cannot be transferred or exchanged for cash.
        </p>
      </section>
      <section>
        <h2>Payments and shop orders</h2>
        <p>
          Paystack processes payments for Fashley Pro and credits, by Mobile Money or card. Prices
          are shown in Ghana cedis before you pay, and we add your purchase as soon as Paystack
          confirms the payment. Shopify handles shop checkout; when products are offered, each order
          shows availability, delivery, shipping and return conditions. If a payment fails, credits
          or Pro are missing, or you need a refund, contact us with your payment reference. Your
          mandatory consumer rights are not affected.
        </p>
      </section>
      <section>
        <h2>Availability and responsibility</h2>
        <p>
          We work to keep Fashley available. We cannot promise that it will always be available or
          produce particular AI results. To the extent allowed by law, we are not responsible for
          losses from relying on generated designs or third-party services. These terms do not
          exclude any responsibility or right that the law does not allow us to exclude.
        </p>
      </section>
      <section>
        <h2>Account closure and changes</h2>
        <p>
          Email us to request account closure. We may restrict accounts that break these terms. We
          may also change the service or these terms with appropriate notice. Contact{" "}
          <a href="mailto:hello@fashley.app">hello@fashley.app</a> for support or questions.
        </p>
      </section>
    </InfoPage>
  ),
});
