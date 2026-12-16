# TraceLab

TraceLab is an interactive code playground with source-driven walkthroughs across 16 languages and live execution in 15 runtimes. Python and JavaScript run in the browser; 11 hosted languages use the TraceLab Node backend and Wandbox public compiler API. Kotlin currently supports walkthroughs only because Wandbox does not list a Kotlin compiler.

## Input handling

For programs that call standard input functions, TraceLab detects common input reads and asks for values one at a time. It then combines the answers into stdin and submits the program to Wandbox. The public Wandbox API runs programs in batch mode, so answers must be collected before execution begins.

Choose **I/O → Paste full stdin** for a complete test case when the guided prompts cannot predict a loop, branch, or input format. Guided mode validates common numeric reads and submits an answer on Enter. Run again to restart guided input. The console and program flow are separate. The walkthrough uses patterns in the source and may differ from the executed control flow.

The editor includes a searchable language picker, lightweight language-aware completion, and Console, I/O, and Feedback panels. Feedback is copied to Render service logs and can also be emailed when an allowed SMTP endpoint is configured. Render Free blocks standard SMTP ports. See [feedback configuration](DEPLOY.md#feedback-email-alerts).

See `DEPLOY.md` for deployment settings and `LAUNCH_CHECKLIST.md` for a release check.

## Dry run

Choose a language and click **Dry run** beside **Run & trace**. Enter each answer in I/O and press Enter, or paste a whole test case before recording. Choose a row in the history, use the arrow keys, or press Play. Replaying a recording makes no compiler requests. Editing the source or starting a new run clears the recording.

- Python records changes to simple local values, lists and tuples after executed lines in the browser.
- C, C++ and Java send a temporary copy to the usual compiler with extra statements that report values from `main`. The editor keeps the original code. The recorder covers simple assignments, input, swaps, loop counters and one-dimensional arrays. Helper functions, pointers and complex expressions may be skipped. The display keeps the last observed values. A dot marks an array element that has not been recorded.
- JavaScript runs in the browser. TypeScript, Go, Swift, Ruby, PHP, Perl and Bash use the same hosted compilers as an ordinary run. The recorder reports common assignments and loop variables. Use simple statements on separate lines. Complex syntax, dynamic objects and function calls may be skipped or affect the instrumented copy.
- SQL replays printed lines from the actual query result. HTML and CSS show source steps with a preview of the complete page. Kotlin has a source walkthrough only. If a hosted compiler is unavailable, TraceLab labels the source view and does not invent values.
- A replay shows up to 200 steps, 16 variables per frame and 32 items per array. The recorder also limits internal events and the size of the compiled copy. Use **Run & trace** to check the original source and compiler diagnostics if a recording is unavailable.

## Verification

Use `npm test` for offline regression tests. With the server running, `node scripts/check-runtimes.cjs http://127.0.0.1:10000` submits one short program per hosted runtime and checks for 12. Append language IDs such as `c java` to run a subset. Only run this integration check against a service you control. It makes real requests to Wandbox and can report provider outages.

Use `node scripts/check-dry-runs.cjs http://127.0.0.1:10000 sample` for the hosted examples or replace `sample` with `input` for the fixed input cases. Add language IDs to select a subset. These checks send only built-in tests. Run one batch at a time and respect the service rate limit.
