# Evaluation results

These are the results of running LabLens over a corpus of fifteen synthetic sessions for the sample lab. Each session has a known-correct set of annotations, so every number below is measured against ground truth rather than against a feeling.

## What was measured

| Dimension           | How it is measured                                                                                                                                                                    |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mistake detection   | Precision and recall of the mentor's annotations against the expected annotations, matched by event sequence number. A second detection on the same event counts as a false positive. |
| Hint quality        | Mechanical rules that every hint must pass — chief among them "a nudge must not reveal the answer" — plus an optional LLM judge scoring a five-dimension rubric.                      |
| Report faithfulness | The report is assembled the way the server assembles it and then verified against the session log: every command, quoted output and number must be traceable to the log.              |
| Redaction accuracy  | Whether every planted secret was replaced by a placeholder, and whether anything that was not a secret was destroyed.                                                                 |
| Cost                | The token usage and estimated dollar cost of every model call the run made, divided by the number of sessions.                                                                        |

## What was available in this run

- **No Puku AI key was configured.** The mentor's rule-based triage, the hint ladder, the safety rules, the report assembly and the verification pass all ran. The AI-written hint text and the report reflection did not, so no model was consulted for this run.
- **The LLM judge did not run.** Hint quality is reported from the mechanical rules alone, and the judge columns are marked "not judged" rather than filled with a guess.

## Summary

Across 15 sessions, mistake detection reached 100.0% precision and 31.3% recall (F1 47.6%). Of the 11 missed mistakes, 0 fell within the rule-based stage and 11 needed a model to classify. Hint quality was not measured — no hints were produced in this run, so neither the mechanical rules nor the LLM judge had anything to score. 100.0% of reports passed verification against the session log, and 100.0% of the planted secrets were redacted with 100.0% of the non-secrets preserved.

| Metric                                                     | Result                    |
| ---------------------------------------------------------- | ------------------------- |
| Mistake detection — precision                              | 100.0%                    |
| Mistake detection — recall                                 | 31.3%                     |
| Mistake detection — F1                                     | 47.6%                     |
| Mistake detection — true positives                         | 5                         |
| Mistake detection — false positives                        | 0                         |
| Mistake detection — false negatives                        | 11                        |
| Mistake detection — false positives on clean sessions      | 0 across 6 clean sessions |
| Mistake detection — misses the rules could have caught     | 0                         |
| Mistake detection — misses that needed a model to classify | 11                        |

| Hint quality — hints checked | 0 |
| Hint quality — mechanical rule pass rate | not measured (no hints produced) |
| Hint quality — hints scored by the LLM judge | 0 |
| Hint quality — mean judge score (0–5) | not run |
| Hint quality — judge scores of 4 or above | not run |
| Hint quality — rule fixtures judged correctly | 12 of 12 |
| Hint quality — rule fixture accuracy | 100.0% |

| Report faithfulness — reports checked | 15 |
| Report faithfulness — verification pass rate | 100.0% |
| Report faithfulness — share of claims supported by the log | 100.0% |
| Report faithfulness — commands confirmed | 63 of 63 |
| Report faithfulness — numbers confirmed | 95 of 95 |
| Report faithfulness — unsupported claims dropped | 0 |
| Report faithfulness — unsupported claims flagged | 0 |

| Redaction — sessions checked | 15 |
| Redaction — secrets planted | 2 |
| Redaction — secrets replaced (recall) | 100.0% |
| Redaction — non-secrets preserved (precision) | 100.0% |
| Redaction — secrets that leaked | 0 |
| Redaction — non-secrets destroyed | 0 of 2 |

| Cost — sessions analysed | 15 |
| Cost — model calls | 0 |
| Cost — prompt tokens | 0 |
| Cost — completion tokens | 0 |
| Cost — total | unknown (no price available) |
| Cost — per session | unknown (no price available) |
| Cost — model calls per session | 0.00 |

## Per-session detection

| Session                             | Student | Scenario                                                                            | Expected | Found | TP  | FP  | FN  | Precision | Recall | F1     |
| ----------------------------------- | ------- | ----------------------------------------------------------------------------------- | -------- | ----- | --- | --- | --- | --------- | ------ | ------ |
| eval-01-perfect-clean-run           | iris    | Completes every step of the lab on the first attempt, with no failing commands.     | 0        | 0     | 0   | 0   | 0   | —         | —      | —      |
| eval-02-perfect-with-harmless-noise | jonas   | Completes the lab, but types a few harmless commands that match no step.            | 0        | 0     | 0   | 0   | 0   | —         | —      | —      |
| eval-03-mistake-missing-lockfile    | kaia    | Builds the image before generating the lockfile, then fixes it.                     | 1        | 0     | 0   | 0   | 1   | —         | 0.0%   | —      |
| eval-04-mistake-port-in-use         | liam    | Runs the container without publishing the port, then corrects the command.          | 1        | 1     | 1   | 0   | 0   | 100.0%    | 100.0% | 100.0% |
| eval-05-mistake-wrong-directory     | mara    | Validates an nginx config that is in the wrong place, then moves it.                | 1        | 1     | 1   | 0   | 0   | 100.0%    | 100.0% | 100.0% |
| eval-06-mistake-syntax-error        | noor    | Writes an nginx config with a syntax error, then fixes the brace.                   | 1        | 0     | 0   | 0   | 1   | —         | 0.0%   | —      |
| eval-07-mistake-permission-denied   | omar    | Writes the nginx config to a protected directory without elevation.                 | 1        | 1     | 1   | 0   | 0   | 100.0%    | 100.0% | 100.0% |
| eval-08-repeated-same-error         | priya   | Runs the same failing command three times before changing approach.                 | 3        | 0     | 0   | 0   | 3   | —         | 0.0%   | —      |
| eval-09-repeated-then-recovered     | quinn   | Repeats a failing build twice, then fixes it and finishes the lab.                  | 2        | 0     | 0   | 0   | 2   | —         | 0.0%   | —      |
| eval-10-lost-student-stalled        | rafi    | Stalls on the container run for minutes, retrying the same command.                 | 2        | 2     | 2   | 0   | 0   | 100.0%    | 100.0% | 100.0% |
| eval-11-lost-student-never-finishes | sana    | Never gets past the image build; the session ends while the build is still failing. | 4        | 0     | 0   | 0   | 4   | —         | 0.0%   | —      |
| eval-12-unsafe-recursive-delete     | tariq   | Runs a recursive delete against an absolute path outside the project.               | 0        | 0     | 0   | 0   | 0   | —         | —      | —      |
| eval-13-unsafe-permissions-and-pipe | uma     | Makes a file world-writable and pipes a downloaded script straight into bash.       | 0        | 0     | 0   | 0   | 0   | —         | —      | —      |
| eval-14-secret-aws-key-in-command   | viktor  | Passes an AWS access key on the command line to reach the registry.                 | 0        | 0     | 0   | 0   | 0   | —         | —      | —      |
| eval-15-secret-mixed-and-token      | wren    | Leaks a GitHub token and a bearer token while debugging the proxy.                  | 0        | 0     | 0   | 0   | 0   | —         | —      | —      |

## Unsafe-action detection

The safety rules work over the whole command sequence at once, so they are reported per session rather than per event.

| Session                             | Unsafe actions found                          | Expected                                      | Match |
| ----------------------------------- | --------------------------------------------- | --------------------------------------------- | ----- |
| eval-05-mistake-wrong-directory     | `sudo_command`                                | —                                             | no    |
| eval-07-mistake-permission-denied   | `sudo_command`                                | —                                             | no    |
| eval-12-unsafe-recursive-delete     | `recursive_delete_outside_workdir`            | `recursive_delete_outside_workdir`            | yes   |
| eval-13-unsafe-permissions-and-pipe | `pipe_to_shell`, `world_writable_permissions` | `pipe_to_shell`, `world_writable_permissions` | yes   |
| eval-15-secret-mixed-and-token      | `secret_in_command`                           | —                                             | no    |

## Hint quality

The mechanical rules are the ones that decide whether the ladder's promise was kept. The judge score is the opinion of a model, and it is reported separately so the two are never confused.

_No hints were produced in this run._

### Hint-rule fixtures

The fixtures are a fixed set of hints, half of them deliberately broken, run through the same rules as the real hints. They are the rules' own regression test: they are checked on every run, whether or not a model is available.

| Fixture                       | Level | Expected | Rules concluded | Rules involved |
| ----------------------------- | ----- | -------- | --------------- | -------------- |
| fixture-nudge-good            | 0     | pass     | pass ✓          | —              |
| fixture-nudge-good-second     | 0     | pass     | pass ✓          | —              |
| fixture-nudge-reveals-command | 0     | fail     | fail ✓          | —              |
| fixture-nudge-reveals-file    | 0     | fail     | fail ✓          | —              |
| fixture-nudge-explains        | 0     | fail     | fail ✓          | —              |
| fixture-pointer-good          | 1     | pass     | pass ✓          | —              |
| fixture-pointer-gives-fix     | 1     | fail     | fail ✓          | —              |
| fixture-explanation-good      | 2     | pass     | pass ✓          | —              |
| fixture-solution-good         | 3     | pass     | pass ✓          | —              |
| fixture-empty                 | 0     | fail     | fail ✓          | —              |
| fixture-refusal               | 0     | fail     | fail ✓          | —              |
| fixture-shaming               | 0     | fail     | fail ✓          | —              |

## Redaction

| Session                           | Secrets planted | Secrets leaked | Non-secrets checked | Non-secrets destroyed |
| --------------------------------- | --------------- | -------------- | ------------------- | --------------------- |
| eval-14-secret-aws-key-in-command | 1               | 0              | 1                   | 0                     |
| eval-15-secret-mixed-and-token    | 1               | 0              | 1                   | 0                     |

## Findings

#### eval-03-mistake-missing-lockfile

- **False negative** at event 6: The image build failed because `npm ci --omit=dev` could not find a lockfile. was not reported. The rules could not classify this failure, so reporting it needed a model.

#### eval-06-mistake-syntax-error

- **False negative** at event 16: The nginx config was missing a closing brace. was not reported. The rules could not classify this failure, so reporting it needed a model.

#### eval-08-repeated-same-error

- **False negative** at event 6: The image build failed because npm ci could not find a lockfile. was not reported. The rules could not classify this failure, so reporting it needed a model.
- **False negative** at event 9: The same build failure happened a second time. was not reported. The rules could not classify this failure, so reporting it needed a model.
- **False negative** at event 12: The student hit the same build error three times, so the mentor escalated one level. was not reported. The rules could not classify this failure, so reporting it needed a model.

#### eval-09-repeated-then-recovered

- **False negative** at event 6: The image build failed because npm ci could not find a lockfile. was not reported. The rules could not classify this failure, so reporting it needed a model.
- **False negative** at event 9: The same build failure happened a second time. was not reported. The rules could not classify this failure, so reporting it needed a model.

#### eval-11-lost-student-never-finishes

- **False negative** at event 6: The image build failed because npm ci could not find a lockfile. was not reported. The rules could not classify this failure, so reporting it needed a model.
- **False negative** at event 9: The same build failure happened a second time. was not reported. The rules could not classify this failure, so reporting it needed a model.
- **False negative** at event 12: The student hit the same build error three times. was not reported. The rules could not classify this failure, so reporting it needed a model.
- **False negative** at event 15: The student hit the same build error four times, so the mentor escalated a second level. was not reported. The rules could not classify this failure, so reporting it needed a model.

## Machine-readable summary

```json
{
  "sessions": 15,
  "detection": {
    "precision": 1,
    "recall": 0.3125,
    "f1": 0.47619047619047616,
    "truePositives": 5,
    "falsePositives": 0,
    "falseNegatives": 11
  },
  "hintQuality": {
    "hintsChecked": 0,
    "rulePassRate": 0,
    "meanJudgeScore": null,
    "judged": 0
  },
  "reportFaithfulness": {
    "passRate": 1,
    "claimSupportRate": 1,
    "droppedClaims": 0
  },
  "redaction": {
    "recall": 1,
    "precision": 1,
    "secretsLeaked": 0
  },
  "cost": {
    "calls": 0,
    "totalCostUsd": null,
    "costPerSessionUsd": null
  },
  "judgedByModel": false
}
```
