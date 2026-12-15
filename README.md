# TraceLab

TraceLab is an interactive code playground with source-driven walkthroughs across 16 languages and live execution in 15 runtimes. Python and JavaScript run in the browser; 11 hosted languages use the TraceLab Node backend and Wandbox public compiler API. Kotlin currently supports walkthroughs only because Wandbox does not list a Kotlin compiler.

## Input handling

For programs that call standard input functions, TraceLab detects common input reads and asks for values one at a time. It then combines the answers into stdin and submits the program to Wandbox. The public Wandbox API runs programs in batch mode, so answers must be collected before execution begins.

Choose **I/O → Paste full stdin** for a complete test case when the guided prompts cannot predict a loop, branch, or input format. Guided mode validates common numeric reads and submits an answer on Enter. Run again to restart guided input. The console and program flow are separate. The walkthrough uses patterns in the source and may differ from the executed control flow.

The editor includes a searchable language picker, lightweight language-aware completion, and Console, I/O, and Feedback panels. Feedback is copied to Render service logs and can also be emailed when an allowed SMTP endpoint is configured. Render Free blocks standard SMTP ports. See [feedback configuration](DEPLOY.md#feedback-email-alerts).

See `DEPLOY.md` for deployment settings and `LAUNCH_CHECKLIST.md` for a release check.

## Verification

Use `npm test` for offline regression tests. With the server running, `node scripts/check-runtimes.cjs http://127.0.0.1:10000` submits one short program per hosted runtime and checks for 12. Append language IDs such as `c java` to run a subset. Only run this integration check against a service you control. It makes real requests to Wandbox and can report provider outages.
