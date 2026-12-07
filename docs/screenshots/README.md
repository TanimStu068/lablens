# Screenshots

Placeholders for the images the README refers to. Replace each file with a
real capture of the running application.

| File                      | What it shows                                                   |
| ------------------------- | --------------------------------------------------------------- |
| `student-dashboard.png`   | The session timeline, the current step, and the coaching panel. |
| `live-coaching.png`       | A hint arriving over the WebSocket while the student works.     |
| `drift-view.png`          | Where the session diverged from the reference solution.         |
| `report.png`              | The verified end-of-session report.                             |
| `instructor-overview.png` | The whole class, who is stuck, and on what.                     |
| `common-mistakes.png`     | The mistakes clustered across the cohort.                       |

## How to capture them

The demo classroom is built to have something in every view:

```bash
pnpm dev
pnpm --filter @lablens/server seed:demo
```

Then open the dashboard at http://127.0.0.1:5173, switch to the instructor
role, and capture each view.

The images are referenced from the [README](../README.md#screenshots) with
relative paths, so they need to keep their names.
