# Findings

What measurement has shown about Jev's behavior, as opposed to what its docs say. Each section names the model version, the data, the method, and what to do differently because of it. Update a section in place when a new run supersedes it; add a section for a new question.

All runs went through OpenRouter. 1.13 is `typesafe/jev-1.13-20260917`; 1.16 is `typesafe/jev-1.16-20261216`, the default since 2026-12-30.

## Moving from 1.13 to 1.16

**Data:** the 713 labeled issues and 2,020 MCP error patterns described below, sent to both models on the same day with the same questions.

| Measure | 1.13 | 1.16 |
|:---|---:|---:|
| Issue type, accuracy | 97.8% | 95.2% |
| Issue type, accuracy with the `bug(…):` / `feat(…):` prefix cut from the titles | 87.6% | 91.0% |
| Issue type, expected calibration error | 0.039 | 0.023 |
| Error origin, `server` called against an `input` label (a wrong call every time it was checked) | 5 | 0 |

**What it means.** 1.13 leaned on what the text claims about itself, and 1.16 judges the content. 707 of the 713 titles open with a prefix that names the type, and that prefix alone, with no model, matches the truth on 95.9% of issues. Cut it and 1.13 loses ten points while 1.16 loses four and comes out ahead. Most of 1.16's extra disagreements are issues filed as `feat` that report a mismatch with documented behavior, or filed as `bug` that ask for something new, which is what the option descriptions tell it to say. The truth also favors 1.13: rows were hand-reviewed only where 1.13 disagreed with the label.

Thresholds in `mcp-error-triage` carried over unchanged. Two flag questions in `fleet-issue-labels` did not, and were reworded (below).

## Run-to-run stability

**Data:** 120 GitHub issues, each sent three times with identical state and questions (one Choice, seven Nouls, two four-level Scores). `jev stability <rows>...`.

| Answer type | Mean largest difference, 1.13 | Mean largest difference, 1.16 | Worst case, 1.16 | Records moving more than 0.05, 1.16 |
|:---|---:|---:|---:|---:|
| Choice (per-option probability) | 0.005 | 0.009 | 0.14 | 6 of 120 |
| Noul | 0.003 to 0.008 | 0.003 to 0.011 | 0.13 | 1 to 7 of 120 |
| Score (weighted, 0 to 3 scale) | 0.027 | 0.037 to 0.044 | 0.25 | 27 to 41 of 120 |

One Choice changed its selected option across the three 1.16 runs; none did on 1.13.

**What it means.** Answers are not bit-identical, but the noise is about one hundredth of a probability point. A threshold does not need hysteresis, a single run is enough, and a before/after comparison can treat a Choice or Noul difference above roughly 0.15 as real. Scores are noisier in absolute terms because the weighted value spans a wider range; compare level probabilities, not the weighted score, when a small difference matters.

## Calibration: a Choice with well-separated options

**Data:** 712 issues with a maintainer-assigned type label, five-option Choice (`bug`, `enhancement`, `documentation`, `question`, `other`), on 1.16. Truth is the label on the issue after a hand review of every row where 1.13 disagreed. `jev calibrate --rows … --truth …`.

| Confidence | Rows | Correct |
|:---|---:|---:|
| 0.9 to 1.0 | 584 | 99% |
| 0.8 to 0.9 | 44 | 91% |
| 0.7 to 0.8 | 32 | 91% |
| 0.6 to 0.7 | 11 | 64% |
| 0.4 to 0.6 | 34 | 62% |
| below 0.4 | 7 | 29% |

Top-1 accuracy 95.2%, expected calibration error 0.023.

**What it means.** 1.16's confidence is close to its accuracy, so read it as stated: at or above 0.7 it was right 98% of the time on 93% of rows, and below 0.7 is where review effort belongs. (1.13 was underconfident in the middle, right 96% of the time at a stated 0.65, which is why older notes put the line at 0.6.) Accuracy here is an upper bound on what Jev adds, since the titles carry the label in a prefix; see the section above.

## Calibration: Noul flags against a labeling policy

**Data:** the same issues, five Noul flags (security, performance, regression, breaking change, blocked upstream). Truth is whether the label is on the issue after review. The first table is 1.13 with the original wording.

| Stated probability | What happened |
|:---|:---|
| below 0.2 | The label was present on 1 of roughly 3,100 question-rows. A low Noul is a reliable "no" |
| 0.3 to 0.7 | Observed rate 0 to 25% against a stated 35 to 65%. These rows were not individually reviewed, so the observed rate is a floor, but the gap is too large to be only that |
| 0.7 to 0.9 | Reviewed by hand. Between none and two thirds held, depending on the flag (bins with more than one row) |
| 0.9 to 1.0 | 100% for security and breaking change, 63% for performance, 40% for blocked upstream, 33% for regression |

**What it means.** The ordering is sound and the magnitudes are not: a Noul works as a screen and as a ranking, not as a trigger. Two separate causes sit behind the overconfidence, and only one is Jev's:

- **The question and the policy differed.** The performance Noul mentioned rate limits; the maintainers' label definition does not count rate-limit messaging. The blocked-upstream Noul asked whether the text *says* the work is blocked; whether the blocker is still open is not in the text. Jev answered the question it was given. A flag is only as good as the match between its wording and the decision it feeds, and that match has to be checked against reviewed examples, not assumed.
- **Literal reading over-fires on surface cues.** "Now returns 403" reads as a regression; an upstream API changing under a server is not one by the label's definition. Two-sided criteria that name the look-alike case ("an upstream change is not a regression") are the fix.

Both flags whose wording strayed from the label definition were rewritten that way: the instruction states what the label means, and the `false` side names what it does not cover (security: text escaped so it displays correctly, a tool that looks up security data; performance: rate limits, response size, pagination). Measured at a 0.7 threshold over the 713 issues:

| Flag | Model | Wording | Flagged | Precision | Recall | Calibration error |
|:---|:---|:---|---:|---:|---:|---:|
| security | 1.13 | original | 2.5% | 83% | 65% | 0.069 |
| security | 1.13 | rewritten | 1.4% | 90% | 39% | 0.060 |
| security | 1.16 | original | 7.0% | 42% | 91% | 0.081 |
| security | 1.16 | rewritten | 2.1% | 87% | 57% | 0.012 |
| performance | 1.13 | original | 6.6% | 47% | 71% | 0.110 |
| performance | 1.13 | rewritten | 1.5% | 91% | 32% | 0.017 |
| performance | 1.16 | original | 16.5% | 25% | 97% | 0.148 |
| performance | 1.16 | rewritten | 2.4% | 76% | 42% | 0.026 |

The rewrite bought precision with recall. More than half of the performance labels it misses are on issues about oversized responses, which the label definition excludes, so part of that loss is the labels disagreeing with their own definition. 1.16 also answers a loosely worded question more broadly than 1.13 does, so an over-broad flag gets worse with the model change unless its wording is fixed.

The other three flags kept their wording and still over-fire on 1.16: at 0.7, precision is 17% for regression, 41% for breaking change, and 40% for blocked upstream.

Practical rule until a flag has been measured: treat below 0.2 as no, send at or above 0.7 to review, and never auto-apply.

## Error triage: a second reader for a rule-based classifier

**Data:** about a thousand grouped MCP server error patterns, each carrying the origin label a rule-based classifier assigned, through `experiments/mcp-error-triage.ts` on 1.13. The label was held out of the state and compared in `derive`. A run cost a few cents. The last bullet is 2,020 later patterns sent to both models.

- **Origin agreed with the rules on 94% of rows.** The disagreements were the useful output. About a fifth were Jev being right: client disconnects and aborted upstream fetches that the rules counted as server bugs were called upstream or unclear, at 0.84 to 0.94 confidence. A third were Jev being wrong at low confidence (0.36 to 0.49), calling a malformed query from the caller a server bug. The rest were ambiguous by construction: a bare "fetch failed with status 404" does not say whose fault it is.
- **`message_clarity` was precise about the text it was given, and the text was the wrong one.** The input's `message` field held the most specific detail available, often an upstream response body the caller never saw. Its "Opaque" level picked out HTML error pages and bare status codes where the caller had in fact been shown a clear message. The input now carries the caller-facing text separately and the question reads only that.
- **The caller-facing text was still half of what the caller saw.** The framework renders a tool error as the message followed by a `Recovery:` hint, and the hint was not in the state. Of 18 patterns scored opaque without it, 14 carried a hint naming the remedy. With the hint sent as `recovery_shown_to_caller` and the question reading both fields, 4 scored opaque, and none of the 4 had a hint.
- **Origin disagreements were the productive signal.** In a hand-verified review, five of eight confirmed problems came from an `upstream` or `input` call against the rules at 0.72 to 0.99. Every `server` call against an `input` label (seven, at 0.60 to 0.74) was a malformed query from the caller, so that one direction now needs 0.75.
- **The `severity` Score restated the occurrence count.** Gated on the top two levels' summed probability, the rows it escalated were mostly input errors with clear messages, flagged by nothing else, in the order of the `occurrences` field in the state. A sort by count gives the same ranking for free, so the question and the field are both gone.
- **The `dx_gap` Noul was removed.** "A better description would have prevented this call" came back above 0.7 for 58% of input errors. A question that is true of most rows separates nothing.
- **No question flagged the most frequent patterns.** Volume needs its own lane in whatever consumes the rows; Jev is not a substitute for a count.
- **Collapsing near-duplicates first halved the input.** Normalizing caller-supplied values (quoted strings, numbers, URLs) and folding the same message across tools cut the pattern count by about 40% and the input tokens, run time, and cost by about half.
- **1.16 dropped the known mistake and kept the thresholds.** The five caller mistakes that 1.13 called `server` all came back `input`, four of them above 0.75. The list of origin disagreements went from 12 to 13 through three changes, and each held up when read: an exhausted upstream budget is no longer called a capacity limit of the server, and two patterns the rules had mislabeled, a tool switched off by its operator and a gateway page returned with a 403, now show up as disagreements. Three more messages scored opaque, all bare upstream failures.

**What it means.** Jev does not replace the rule-based classifier; the rules are free and agree with it 94% of the time. It earns its place as a second reader: the disagreement list is a short review queue that catches misclassification in either direction, and the clarity score finds error messages worth rewriting, which no rule does. It ranks leads for someone who will verify them. Early clarity leads that did not hold up all failed for the wrong-text reason above.

## Working rules drawn from the above

- On 1.16, trust a well-separated Choice at 0.7 and up; spend review on what falls below.
- Use a Noul to rule out and to rank. Measure it against reviewed examples before giving it a threshold that triggers anything.
- When a flag over-fires, rewrite the question before moving its threshold. Say what the label means, and name the look-alike on the `false` side.
- Before trusting an agreement rate, check whether the answer is already in the state. A title prefix, a filename, or a tag can carry the label; strip it, run again, and compare.
- On a Score, gate on summed level probabilities, not on the top level's confidence.
- When a held-out label exists, the disagreements are the deliverable.
- A question that is true of most records is noise; check each question's base rate on real data before keeping it.
- Check that each field in the state is what its name says before trusting a question about it. A precise answer about the wrong text looks identical to a precise answer about the right one.
- If an answer tracks a number that was sent in the state, drop the question and sort by the number.
- Deduplicate before sending. Normalizing the values that vary between otherwise identical records is the cheapest cost reduction available.
