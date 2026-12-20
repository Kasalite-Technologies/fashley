import { createFileRoute } from "@tanstack/react-router";
import { InfoPage } from "@/components/InfoPage";
export const Route = createFileRoute("/privacy")({
  head: () => ({
    meta: [
      { title: "Privacy Policy | Fashley" },
      {
        name: "description",
        content:
          "Read how Fashley uses your account details and fabric photos, keeps saved designs private, and handles privacy requests.",
      },
      { property: "og:title", content: "Privacy Policy | Fashley" },
      {
        property: "og:description",
        content:
          "Read how Fashley uses your account details and fabric photos, keeps saved designs private, and handles privacy requests.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
    links: [{ rel: "canonical", href: "https://fashley.app/privacy" }],
  }),
  component: () => (
    <InfoPage title="Privacy Policy">
      <p>Last updated: 19 December 2026</p>
      <section>
        <h2>Information we collect</h2>
        <p>
          We store your account details, including your email address. We also store images you
          save, generated designs and your design choices. Your plan, credit balance, usage and
          payment records are kept in your account. If you ask for shop notifications, we keep your
          email and the section you selected. We may process technical information to run and
          protect the service.
        </p>
      </section>
      <section>
        <h2>How we use your information</h2>
        <p>
          We use your information to run your account and create designs from your fabric. It lets
          us keep saved designs, apply your plan and credits, and process payments. We also use it
          to answer support requests and send shop availability emails you asked for. When you
          request a design, your uploaded fabric photo goes to our AI provider for processing. Do
          not upload sensitive information or images you do not have permission to use.
        </p>
      </section>
      <section>
        <h2>Storage and service providers</h2>
        <p>
          Clerk handles sign-in. Cloudflare hosts Fashley and stores account data and private
          images. OpenRouter sends design requests to the AI model that creates your designs.
          Paystack processes payments, and Shopify handles shop checkout. These providers process
          the information they need to provide their services. This may happen outside your country.
          Fashley does not store card or Mobile Money details; Paystack handles them.
        </p>
      </section>
      <section>
        <h2>Sharing and security</h2>
        <p>
          Saved images are private by default. Anyone with a share link can view the image until the
          link expires, normally after 24 hours. They can save the image or forward the link. We use
          access controls to protect your account. No online service is completely risk-free.
        </p>
      </section>
      <section>
        <h2>Retention and your choices</h2>
        <p>
          We keep account details and saved designs for as long as we need them to provide the
          service. You can delete saved designs from your wardrobe. Contact us to request access to
          your information, a correction or account deletion. You can also ask us to remove you from
          notification lists. We may need to keep some transaction records for legal or accounting
          reasons, or to resolve disputes. Backups may take more time to expire.
        </p>
      </section>
      <section>
        <h2>Cookies and local storage</h2>
        <p>
          We use essential browser storage for sign-in and your cart. Other sites you choose to
          visit have their own privacy policies. Fashley is not intended for children under 18.
        </p>
      </section>
      <section>
        <h2>Contact and changes</h2>
        <p>
          For questions or privacy requests, email{" "}
          <a href="mailto:hello@fashley.app">hello@fashley.app</a>. We may change this policy as the
          service changes. The date above will show when it was last updated.
        </p>
      </section>
    </InfoPage>
  ),
});
