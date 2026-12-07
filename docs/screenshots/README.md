# Screenshots

The images the top-level README refers to. Every one of them is a real capture
of the running application against the seeded demo classroom, not a mockup.

| File                      | What it shows                                            |
| ------------------------- | -------------------------------------------------------- |
| `student-dashboard.png`   | The session list, filtered by the student id.            |
| `live-coaching.png`       | The session timeline, the steps, and the coaching panel. |
| `drift-view.png`          | Where the session diverged from the reference solution.  |
| `report.png`              | The verified end-of-session report.                      |
| `instructor-overview.png` | The whole class, who is stuck, and on what.              |
| `common-mistakes.png`     | The mistakes clustered across the cohort.                |

The images are referenced from the [README](../../README.md#screenshots) with
relative paths, so they need to keep their names.

## How to recapture them

The demo classroom is built to have something in every view:

```bash
pnpm dev
pnpm --filter @lablens/server seed:demo
```

Then open the dashboard at http://127.0.0.1:5173, sign in with the demo
student id `ada`, and capture each view. The instructor views need an
instructor token; the student views need a student token.

The captures are 1440x900 at a 2x device pixel ratio, in dark theme, so the
terminal and the charts keep their contrast on a white page.
