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

Every feedback submission is written to the Render service logs. To also send it to an inbox, add these variables in the Render Dashboard under the `tracelab-free` service's **Environment** page:

- `FEEDBACK_EMAIL_TO`: inbox that should receive feedback
- `SMTP_HOST`: SMTP server host
- `SMTP_PORT`: usually `587` (STARTTLS) or `465` (TLS)
- `SMTP_SECURE`: `false` for port 587, `true` for port 465
- `SMTP_USER` and `SMTP_PASS`: SMTP account credentials
- `SMTP_FROM`: optional verified sender address; defaults to `SMTP_USER`

Keep SMTP credentials only in Render environment variables; never commit them or share them in chat. If SMTP is not configured or email delivery fails, feedback remains in the Render service logs and the form reports that status. Do not include passwords, API keys, or personal information in feedback.

## Verify

After deployment, open `https://YOUR-SERVICE.onrender.com/api/health`. The response should have `ok: true` and identify Wandbox as the provider. Then open TraceLab, choose a language, enter code that reads from standard input, and follow the prompts shown in **I/O**. The page collects all answers first, then sends them to Wandbox as stdin in one execution request.

You can also run `bash smoke_test.sh https://YOUR-SERVICE.onrender.com` from a shell with `curl` available. The C++ response should contain output `21` and `ok: true`.

## Input behavior

Wandbox executes programs in batch mode: it cannot pause to ask a browser user for input while the program is running. TraceLab detects common input calls, collects their answers one at a time in the page, and sends the completed lines to Wandbox before execution. When code reads multiple values in one call (for example, `scanf("%d %d", ...)`), enter those values separated by spaces in the answer field.

## Free-tier behavior

Render Free services may sleep while inactive, so the first request after inactivity can take longer. Wandbox is a public service; availability, compiler catalog, and throttling are controlled by Wandbox.
