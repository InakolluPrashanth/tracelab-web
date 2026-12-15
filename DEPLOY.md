# TraceLab — Render Deployment

## Service type
Deploy this repository as a **Render Web Service**, not a Static Site. The Node server serves `public/index.html` and provides `/api/health`, `/api/runtimes`, `/api/diagnostics`, and `/api/execute`.

## Render settings

- Runtime: Node
- Build command: `npm install`
- Start command: `npm start`
- Health check path: `/api/health`
- Root directory: leave blank

The included `render.yaml` can also be used with Render Blueprints. No Wandbox API key is required; the backend calls Wandbox's public API. `WANDBOX_API_URL` is optional and defaults to `https://wandbox.org/api`.

## Feedback email alerts

Every submission is recorded in the Render service logs. Search for `TraceLab feedback received`. Log retention is limited, so export any reports you need to keep.

[Render Free blocks outbound SMTP ports 25, 465 and 587](https://render.com/docs/free). Gmail SMTP on those ports will fail. Leave SMTP unset to use the free log-only setup. For optional email alerts, choose a mail service that supports an allowed port with TLS, such as STARTTLS on port 2525 if available. Enter the settings under the service's **Environment** tab in Render.

- Set `FEEDBACK_EMAIL_TO` to the recipient inbox.
- Set `SMTP_HOST` and `SMTP_PORT` to the provider's submission endpoint.
- Use `SMTP_SECURE=false` for required STARTTLS or `true` for implicit TLS.
- Set `SMTP_USER`, `SMTP_PASS` and the verified sender `SMTP_FROM` on Render only.

Keep credentials out of Git. If delivery fails, check the service logs for the original feedback.

## Verify

After deployment, open `https://YOUR-SERVICE.onrender.com/api/health`. The response should have `ok: true` and identify Wandbox as the provider. Then open TraceLab, choose a language, enter code that reads from standard input, and follow the prompts shown in **I/O**. The page collects all answers first, then sends them to Wandbox as stdin in one execution request.

You can also run `bash smoke_test.sh https://YOUR-SERVICE.onrender.com` from a shell with `curl` available. The C++ response should contain output `21` and `ok: true`.

## Input behavior

Wandbox executes programs in batch mode: it cannot pause to ask a browser user for input while the program is running. TraceLab detects common input calls, collects their answers one at a time in the page, and sends the completed lines to Wandbox before execution. When code reads multiple values in one call (for example, `scanf("%d %d", ...)`), enter those values separated by spaces in the answer field.

For custom formats, pick **I/O → Paste full stdin** to send a whole test case, including blank lines. This skips guided input checks. **Stop** discards pending results in the browser. A request already sent to Wandbox can still complete there.

## Free-tier behavior

Render Free services may sleep while inactive, so the first request after inactivity can take longer. Wandbox is a public service; availability, compiler catalog, and throttling are controlled by Wandbox.
