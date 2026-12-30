# Writing questions for Jev

Condensed from TypeSafe's docs. The live pages are the source of truth: [primitives](https://docs.typesafe.ai/primitives.md), [confidence](https://docs.typesafe.ai/confidence.md), [state](https://docs.typesafe.ai/concepts/state.md), [advanced structure](https://docs.typesafe.ai/primitives/advanced.md), [model jaggedness](https://docs.typesafe.ai/model-jaggedness.md) (known failure modes), and the [model changelog](https://docs.typesafe.ai/changelog.md). Re-read the last two when a new Jev version ships.

## The model

Jev does not generate text. It ingests `state` once and answers every question in one parallel pass, returning only values inside the schema you declared, each with probabilities. It cannot return an invalid value; it can return the wrong valid one. Jev is trained with RLCD so that confidence tracks accuracy in aggregate. The limits are 32k tokens for state plus the longest question and 64k for state plus all questions. Jev also reads images, which this harness does not send.

## Rules

1. **One snap judgment per question.** Something a knowledgeable person answers in a second. Split anything that needs reasoning into several questions and combine them in code.
2. **Ask everything in one call.** Extra questions cost tokens, not time. Ask the branch-specific questions up front and let code ignore the ones that don't apply.
3. **Write the literal condition.** Jev answers the question as written. Negations, scoping words, implied conditions are taken at face value. If you find yourself explaining what you meant after a wrong answer, that explanation belongs in `instructions`.
4. **The question ID is not sent.** Put the whole question in `instructions`.
5. **Choice sets get an `other`/`unclear` option** so the model can say nothing fits. Jev leans toward the option listed first; when an answer matters, reverse the options and check that it holds.
6. **Score levels describe concrete situations**, in order, standing on their own. Use Score for "how much", Noul for "whether". A Noul at 0.5 means "equally likely yes or no", not "medium".
7. **Criteria extend the instruction; never contradict it.** A Noul where `true` means "no" underperforms. Use the `false` side to name the look-alike that should not count; doing that took one flag from 25% to 76% precision ([findings](findings.md)).
8. **Point at state by path** in backticks: `` `ticket.messages[0].text` ``. Name fields in the state object; send only the fields the questions need. Irrelevant material lowers accuracy.
9. **Structured entries when boundaries are close.** An option can be `{ what, not_for, examples }`. For a deep taxonomy, one Choice per level, walked in code. `null` works only as a Choice option value, for an option that needs no description.
10. **Keep in code:** counting, arithmetic, date comparison (have Jev pick month/day from enumerated options with a "not stated" choice, assemble in code), numeric encodings (convert hex colors to names first), and any generation (find candidates with a regex or an LLM, let Jev pick).

## Reading answers

- `confidence` summarizes how peaked the distribution is. A flat distribution usually means the criteria don't separate the options for that state, not that the model is confused.
- Thresholds scale with risk: one floor for "route to a human", then a per-action bar. For a Noul the docs start at 0.7 for yes and 0.3 for no, with the middle going to a person. Tune on your own data, then **pin the model version** (`JEV_MODEL=typesafe/jev-1.16`); aliases move.
- Don't expect arithmetic identities across questions. `P(noul)` and `1 - P(not noul)` won't sum to 1; a threshold tuned on a Noul doesn't carry to a Choice. A Choice is relative (which option), a Noul is absolute (does this hold).
- State is not treated as hostile. Text that argues for its own classification can move the answer (1.16 resists it better than earlier versions, by TypeSafe's account); if users control the state, test that.
