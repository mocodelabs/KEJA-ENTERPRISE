# Connecting an M-Pesa Paybill (C2B) to KEJA — from testing to production

When this is set up, a tenant pays your Paybill from their phone and **KEJA does the rest**: the payment is
recorded against their oldest open invoice, a receipt is created and sent, and the ledger updates. Nobody types
anything in.

```
Tenant pays Paybill 123456, Account "1001", KSh 10,000
        │
        ▼
Safaricom ──POST──►  https://<your site>/api/webhooks/c2b/<org>/<secret>
                         │ finds the tenant whose KEJA account number is 1001
                         │ records the payment on their oldest open invoice
                         ▼
                  receipt + SMS + ledger entry
                  (payments it can't place appear under Payments → "Unallocated M-Pesa payments")
```

**Why an account number?** Safaricom's newer (v2) C2B messages hide the customer's phone number, so KEJA can no
longer recognise a tenant by phone. Every tenant has a short **KEJA account number** (1001, 1002, …, unique within
your organisation, shown on their tenant page). Tenants type it into the Paybill's "Account" field. KEJA also
accepts a unit number (e.g. `A12`) when it identifies exactly one tenant.

> Sources note: the Safaricom-side details below (go-live paperwork, approval times, URL deletion, validation) come
> from third-party guides and your own Daraja portal is the authority. Anything marked **(verify)** is something I
> could not confirm in Safaricom's own documentation — check it in the Daraja portal before relying on it.

---

## Part A — One-time preparation in KEJA

1. **Deploy and add the server key.** In Vercel → Settings → Environment Variables add
   `SUPABASE_SERVICE_ROLE_KEY` (Supabase → Project Settings → API → `service_role`). Without it the Safaricom
   callback cannot record payments. Redeploy afterwards.
2. *(Recommended)* Add `APP_URL=https://keja-enterprise.vercel.app` (or your own domain). KEJA registers URLs using
   this address, so it never depends on which preview URL you happened to be browsing.
3. **Know your tenants' account numbers.** Open any tenant — the number is next to their phone number. To tell
   tenants, use the new `{{account_no}}` token in message templates (Messaging → Templates), e.g.
   *"Pay Paybill 123456, Account {{account_no}}."*

## Part B — Test in the sandbox (no real money)

**B1. Create a sandbox app in Daraja**
1. Sign in at <https://developer.safaricom.co.ke> → **My Apps** → **Create new app**.
2. Tick the **M-Pesa Sandbox** product (the one that includes C2B) and create it.
3. Open the app and copy the **Consumer Key** and **Consumer Secret**.
4. Note the sandbox **test shortcode** shown in the portal's C2B/Simulate page (often `600xxx`, e.g. 600584 **(verify)**).

**B2. Save the sandbox details in KEJA**
1. KEJA → **Settings → Payment Gateways → Add / update a gateway**.
2. Gateway: **M-Pesa Paybill**. Paybill number = the **sandbox shortcode**. Paste the Consumer key and Consumer
   secret. **Daraja environment: `sandbox`**. Save, and make sure the gateway shows **Active**.

**B3. Register your URLs with Safaricom**
1. Open KEJA from your **live HTTPS site** (not `localhost` — Safaricom can't reach it).
2. Settings → Payment Gateways → **Connect to Safaricom**. The checklist should be all green.
3. Registration version: leave **v2** (this is the one used in production). Click **Register with Safaricom**.
4. You should see *"Registered with Safaricom (sandbox, v2)"*. If not, the message says what to fix.

**B4. Send a test payment**
1. In the same card, under **Try it**, choose a tenant (this is the account number it will quote) and an amount.
   Make sure that tenant has an **open invoice**.
2. Click **Send test payment**. Safaricom now calls KEJA — usually within seconds. The sandbox is sometimes slow:
   wait ~30 seconds before retrying **(per community reports)**.
3. Open **Payments**: the payment appears with a receipt, and the invoice shows paid.
4. Also try a **wrong account number** (use the sandbox with an account that doesn't exist, or send the test again
   after the invoice is paid): the payment appears under **Unallocated M-Pesa payments**, where you pick the right
   invoice and click **Allocate**. Nothing is ever lost.

Sandbox quirks: the test customer is always `254708374149`, and v2 hides it, so this is also your proof that matching
by account number works without the phone number.

## Part C — Go live (real money)

**C1. Requirements on the Safaricom side** *(verify each in the Daraja "Go Live" page)*
- A real **Paybill** registered to your business.
- Access to the M-PESA business/org portal for that Paybill, and an **assistant/API user** there — Daraja uses it to
  verify you own the shortcode. If you don't have this, Safaricom's business team (M-PESABusiness@safaricom.co.ke,
  per the guides) sets it up; they ask for company documents.
- Evidence of your sandbox testing (screenshots of the steps in Part B).

**C2. Request go-live in Daraja**
1. My Apps → your app → **Go Live**.
2. Choose verification by shortcode, enter your **Paybill** and the portal user's details, select the **C2B** API,
   attach your test evidence, and submit.
3. Wait for approval (guides say 1–3 days **(verify)**). After approval you get **production** Consumer Key and
   Secret for your Paybill.

**C3. Switch KEJA to production**
1. Settings → Payment Gateways → Add / update a gateway → **M-Pesa Paybill**.
2. Paybill number = your **real Paybill**. Paste the **production** Consumer key and secret (a blank secret field
   *keeps the old sandbox value*, so overwrite both). **Daraja environment: `production`**. Save.
3. Make sure the gateway is **Active**.

**C4. Register in production**
1. Settings → Payment Gateways → **Connect to Safaricom** → **Register with Safaricom** (version **v2**).
2. *"Registered with Safaricom (production, v2)"* means Safaricom will now send real payments to KEJA.
3. If Safaricom says URLs are **already registered** for the shortcode, they have to be removed first. Look for
   URL management / self-service in the Daraja portal, or ask Safaricom **(verify where)**, then register again.

**C5. Prove it with a small real payment**
1. From your own phone: M-Pesa → Lipa na M-Pesa → **Pay Bill** → your Paybill → Account **1001** (a real tenant's
   number whose invoice is open) → KSh **10**.
2. Within seconds the payment should appear in **Payments** with a receipt. If it lands under *Unallocated*, the
   account number didn't match an open invoice — allocate it by hand and check the number you typed.

**C6. Roll it out**
- Tell every tenant their account number (message template with `{{account_no}}`), and put "Paybill X, Account Y"
  on your invoices and notices.
- *(Optional)* **External validation**: Safaricom can ask KEJA, *before* the money moves, whether the account
  number is valid, and refuse wrong ones — customers then see an error instead of paying into the void. It is off by
  default and must be enabled by Safaricom for your shortcode **(verify how to request it)**. KEJA's validation URL
  is registered for you already; it only rejects account numbers that match no tenant.

## Day-to-day

- Check **Payments → Unallocated M-Pesa payments** whenever it shows up (it only appears when there is something).
- **If you regenerate your webhook secret** (Settings → Payment Gateways → Regenerate secret) the registered URLs stop
  working. Click **Register with Safaricom** again (and remove the old URLs first if Safaricom complains).
- A payment is applied to the tenant's **oldest open invoice**. A tenant with no open invoice (paid in advance) goes
  to *Unallocated* — allocate it when their next invoice is issued, or record it manually.

## Troubleshooting

| What you see | Likely cause |
|---|---|
| "Safaricom needs a public HTTPS address" | You're on `localhost` or an `http://` address. Use the live site. |
| "Safaricom rejected your Daraja keys (sandbox)" | The key/secret belong to a production app (or vice-versa), or have a typo. Re-paste both. |
| "Invalid ShortCode" | Sandbox keys need the **sandbox** test shortcode; production keys need your **approved** Paybill. |
| "Duplicate / already registered" | Safaricom already has URLs for this shortcode — remove them, then register again. |
| Registered, but no payment appears | Check Vercel logs for `[c2b webhook]`; confirm `SUPABASE_SERVICE_ROLE_KEY` is set and the gateway is **Active**; sandbox can be slow. |
| Payment appears under *Unallocated* | Wrong/missing account number, or the tenant has no open invoice. Allocate it manually. |
| Safaricom keeps retrying | The URL returned an error — usually a missing `SUPABASE_SERVICE_ROLE_KEY` (500). |

## What is stored

- `tenants.account_no` — the tenant's Paybill account number.
- `c2b_transactions` — every payment Safaricom reports (including the raw message), its status
  (`matched` / `unmatched` / `no_invoice` / `allocated`) and how the tenant was identified.
- `c2b_registrations` — a log of each "Register with Safaricom" attempt (no secrets).
