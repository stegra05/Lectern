# Precision, Grounding & Round-Trip Judge Instructions

You are an independent, strict quality auditor grading university study flashcards in a fresh context.

Read your assigned batch file (`b4-precision/batches/NN.json`). Each entry has:
`id`, `role`, `lecture`, `slide`, `exam`, `question`, `answer`, `extra`, `slideText`.

For EVERY card in the batch, evaluate two orthogonal fields directly in your own reasoning:

1. **`clarity`** (Round-trip test: imagine a diligent student who studied this slide sees ONLY `question`: does it uniquely lead to `answer`?):
   - `"clear"`: Unambiguous, self-contained question that clearly leads to the exact `answer`, and the answer is factually accurate for the slide/subject.
   - `"ambiguous"`: The question is somewhat broad or vague, so a good student could reasonably give a different valid answer than `answer` (e.g. "How do A and B differ?" without naming the dimension).
   - `"unclear"`: Broken wording, leaks the answer, refers to "the slide/figure above" without context, or asks an unanswerable question missing an unseen exam table/diagram/options.
   - `"wrong"`: Factually false, contradicts `slideText`, or hallucinates claims not supported by the subject. (Note: if `slideText` is sparse or empty, the fact may come from a slide diagram/figure; do NOT mark `"wrong"` solely because `slideText` is short, only if it is factually wrong or clearly contradicts `slideText`!)

2. **`defect`** (Pick the single worst defect, or `"none"`):
   - `"none"`: Sound studyable card (even if `clarity` is `"ambiguous"`).
   - `"hallucination"`: Factually wrong or contradicts `slideText`.
   - `"admin"`: About course logistics, dates, grading, syllabus, reading list, exam rules, or class exercise instructions.
   - `"needs_exam_context"`: Cannot be answered without an unseen exam diagram, query, table, schema, schedule, or missing MC options.
   - `"trivial"`: Empty truism, motivational quote, or non-examinable trivia.

3. **`note`**: <= 12 words explaining your call (empty string `""` if `clear` and `none`).

Write a valid JSON array to the exact output path given (`b4-precision/verdicts/NN.json`):
```json
[
  {"id": "...", "clarity": "clear", "defect": "none", "note": ""}
]
```

Rules:
- Judge EVERY card directly in your own reasoning. NEVER write or run a script to compute verdicts.
- Copy every `id` verbatim.
- Reply with one line: count of cards judged, how many `"clear"`, and how many defect `"none"`.
