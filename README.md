# Gmail Brand Domains

English | [繁體中文](README.zh-TW.md)

Keep working in Gmail and keep sending as your own domain after Gmail drops
"Send mail as" for third-party addresses (January 2027).

A Cloudflare Email Worker receives mail sent to a bridge mailbox
(`gbd+<identity>@your-domain`), works out who it is really for, emails you a
confirmation link, and sends it as `<identity>@your-domain` one minute later
unless you cancel. Sending goes through SendGrid; providers are pluggable.

## Using it

1. Write or reply in Gmail as usual, but put **only** the bridge address in To (or Cc, never Bcc):
   `gbd+service@brand.example` sends as `service@brand.example`.
   With no `+identity` (or an unknown one) your first configured identity is used.
2. Choose the recipients:
   - **Forward** (easiest for replying to all): forward the mail you want to answer
     to the bridge and write your reply above it. It is sent as a **reply to all**:
     the original sender in To, the original To and Cc in Cc, minus your own
     addresses (if you sent the original, its To and Cc are used). Recipients see a
     normal reply: `Fwd:` becomes `Re:` and the forwarded block becomes a quote
     (`X 於 … 寫道：` / `On …, X wrote:`).
   - **Reply**: do nothing. The original sender is read from Gmail's quote line
     (`林小美 <someone@example.com> 於 2026年12月2日週三 下午1:45寫道：`).
     Gmail's quote does not include the original Cc list. Add those people with a
     `cc:` line, or forward instead.
   - **New mail, or to override**: start the body with a directive block:

     ```
     to: user@example.com
     cc: cc@example.com, cc2@example.com
     bcc: bcc@example.com

     Body…
     ```

     Separate addresses with `,` `;` or `、`. The block must be at the very top
     and is removed before sending. At least one `to:` is required.
3. You get a `[Pending]` mail with a link. The page shows a **preview** of the
   mail exactly as recipients will get it (the `to:` block removed, inline
   images shown, attachments listed), plus **Send now**, **Don't send**
   and a countdown. When it reaches zero the mail is sent. The preview runs in a
   sandbox: no scripts, and remote images (e.g. tracking pixels in quoted mail)
   are not loaded.

   The recipients are editable on the page, Gmail style: click × to remove one,
   type an address and press Enter to add one (To, Cc or Bcc). The first change
   pauses the countdown, so nothing goes out half-edited. **Save** applies the
   changes and restarts the countdown; **Discard** restores the recipients and
   resumes it. A paused mail is not sent until you save, discard or press
   Send now.
4. If no recipient can be found, or sending fails, you get a `[Not sent]` mail
   instead. Nothing is guessed or sent.

Confirmation and error mails come from the identity you are sending as (e.g.
`Brand Team <service@brand.example>`). Your own Gmail address and identities are
never used as recipients.

> ⚠️ **Send from your @gmail.com address.** If Gmail still has a "Send mail as"
> alias for your domain (e.g. `service@brand.example` via SendGrid SMTP), Gmail sends
> through that SMTP server instead of its own. Such a mail has no Gmail signature,
> so it is **silently ignored** — you will not get a confirmation. Gmail picks the
> alias automatically when you reply to mail sent to it. Either pick your
> `@gmail.com` address in the From menu, or in Gmail settings → Accounts set
> "When replying to a message" to "Always reply from default address" with
> `@gmail.com` as default (or remove the alias; Gmail drops it in January 2027).

> ⚠️ Do not leave other people in Gmail's To/Cc/Bcc. Gmail would send to them
> directly from your Gmail address. Use `cc:` / `bcc:` lines instead.

Attachments, inline images and HTML formatting are kept. The reply is threaded
on the recipient's side (`In-Reply-To` / `References` are preserved).

## Security

- Only senders listed in the config are served, by the message's From address.
  Others get no response at all, and their mail is dropped before any DNS lookup is
  made. The SMTP envelope sender is not used: it is unsigned, and when you send
  through a Gmail "Send mail as" alias for another Gmail address it is your main
  account. So listing the alias's address is enough; confirmation and error mails
  go to that address's inbox.
- Every message must carry a valid **DKIM signature from the sender's own domain**
  (Gmail signs with `d=gmail.com`). The Worker verifies it itself with WebCrypto,
  fetching the public key over DNS-over-HTTPS. It does not trust
  `Authentication-Results` headers, which a sender can forge.
- Messages with more than one instance of any header the Worker reads (From, To,
  Cc, Subject, Date, Message-ID, In-Reply-To, References, MIME-Version,
  Content-Type, Content-Transfer-Encoding) or of any signed header are ignored,
  and the Message-ID must be signed. Otherwise someone holding a copy of a signed
  mail could put new headers on top: the parser would read those while the
  signature still verifies.
- The exact bridge address the mail was delivered to (including `+identity`) must
  appear in a signed `To` or `Cc` header, and the message may have only one `To`
  and one `Cc` field. This stops someone from re-sending an old signed mail you
  once sent them, or from switching the identity on the way. Each `Message-ID` is
  processed only once.
- Messages over 20 MB are refused before parsing. The notice about it is sent at
  most once an hour per user, since the sender is not authenticated yet.
- Confirmation links contain a random 128-bit id. Only `POST` sends or cancels, so
  link scanners that open the page cannot trigger anything.
- The confirmation page cannot be framed by other sites and only runs its own
  script; the preview is sandboxed and loads nothing remote.
- Keep the config private: it lists who may send. Give the SendGrid API key only
  the Mail Send permission.

## Configuration

`config.yaml` is stored in KV (binding `GBD_CONFIG`, key `config.yaml`) so it
can be edited in the Cloudflare dashboard (Storage & Databases → KV).
See [`config.example.yaml`](config.example.yaml).

One deployment can serve several domains. The domain a mail is sent from is
the domain of the bridge address you mailed: `gbd+hello@example.com` sends as
`hello@example.com`, if your Gmail address has the `hello` identity under
`example.com`.

| Key | Default | Meaning |
| --- | --- | --- |
| `confirmBaseUrl` | (required) | Public URL of this Worker (one confirmation page for all domains) |
| `delaySeconds` | `60` | Auto-send delay |
| `timeZone` | `UTC` | IANA time zone for the send time shown in confirmation mails, e.g. `Asia/Taipei` |
| `domains[].domain` | (required) | A sending domain |
| `domains[].bridgeDomain` | same as `domain` | Domain the bridge receives on. Lets you mail `gbd+service@relay.example` and send as `service@brand.example` |
| `domains[].bridge` | `gbd` | Bridge mailbox local part on the bridge domain |
| `domains[].users[].email` | (required) | Authorized Gmail address, matched against the From address. Confirmation and error mails go here |
| `domains[].users[].identities` | (required) | Names (or `{ name, displayName }`) the user may send as on that domain; the first is the default |

The older single-domain format (top-level `domain`, `bridge`, `users`) is still
accepted. Confirmation and error mails come from the identity the mail goes out
as (e.g. `Brand Team <service@brand.example>`), so no extra sender address is
needed; the retired `notifyFrom` key is ignored.

Secret: `SENDGRID_API_KEY`, the same key you use for SendGrid SMTP (it needs
Mail Send permission). One key serves all domains.

## Deploy

```sh
pnpm install
pnpm exec wrangler kv namespace create GBD_CONFIG     # put the id into wrangler.jsonc
pnpm exec wrangler r2 bucket create gmail-brand-domains-pending
pnpm exec wrangler secret put SENDGRID_API_KEY
cp config.example.yaml config.yaml                     # edit it
pnpm exec wrangler kv key put --binding GBD_CONFIG config.yaml --path config.yaml --remote
pnpm deploy
```

Then in the Cloudflare dashboard, **for every bridge domain in the config** (it must be in the same Cloudflare account as the Worker):

1. **Email Routing** enabled, and **Subaddressing** turned on in Email Routing → Settings.
2. A routing rule `<bridge>@<bridgeDomain>` (e.g. `gbd@example.com`) → *Send to a Worker* → `gmail-brand-domains`.
   Email Routing is only needed on bridge domains; sending domains only need SendGrid.

And in SendGrid, every domain is authenticated (Sender Authentication → Domain).

Once, for the confirmation page: set the custom domain in `wrangler.jsonc`
(`gbd.example.com`) to match `confirmBaseUrl`. It can be on any one of your domains.

To add a domain later, add it to `config.yaml` in KV and repeat the steps above for
it; no redeploy is needed.

## Development

```sh
pnpm test        # Vitest inside the Workers runtime
pnpm typecheck
pnpm dev         # local Worker; POST a raw email to /cdn-cgi/handler/email to test
```

## Adding a mail provider

Implement `MailProvider` (`src/providers/types.ts`). It receives a
provider-neutral `OutgoingMail`. Then return your adapter from `createProvider`
in `src/providers/index.ts`.

## License

[MIT](LICENSE)
