/** Pure card planning: course-wide goal budget, exam priority, worth ordering, role assignment. */

import { GOAL_PRESETS, RECURRING_CARDS, type Goal, type Role } from './cards/roles.ts'
import type { Concept, Fact, Topic } from './course.ts'
import { WORTH_UNKNOWN } from './decide.ts'
import type { Preset } from './presets.ts'

export interface Slot {
  concept: Concept
  fact: Fact
  role: Role
}

export interface Plan {
  slots: Slot[]
  beyondGoal: Concept[]
}

export const budget = (goal: Goal, slides: number) =>
  Math.ceil(GOAL_PRESETS[goal].cardsPerSlide * slides)

const worth = (fact: Fact) => fact.worth ?? WORTH_UNKNOWN
const asked = (fact: Fact) => fact.exam?.papers ?? 0

export function plan(
  lectures: { topics: Topic[]; slides: number }[],
  goal: Goal,
  preset: Preset,
): Plan[] {
  const concepts = lectures.map((l) => l.topics.flatMap((t) => t.concepts))
  const recurring = new Set<Fact>()
  const candidates: Fact[] = []
  for (const concept of concepts.flat()) {
    if (concept.since === undefined) {
      candidates.push(...concept.facts)
      continue
    }
    const best = [...concept.facts]
      .sort((a, b) => asked(b) - asked(a) || worth(b) - worth(a))
      .slice(0, RECURRING_CARDS)
    for (const fact of best) recurring.add(fact)
    candidates.push(...concept.facts.filter((fact) => fact.exam && !recurring.has(fact)))
  }
  const allowed = budget(
    goal,
    lectures.reduce((sum, l) => sum + l.slides, 0),
  )
  const chosen = new Set(
    candidates
      .map((fact, order) => ({ fact, order }))
      .sort(
        (a, b) =>
          asked(b.fact) - asked(a.fact) || worth(b.fact) - worth(a.fact) || a.order - b.order,
      )
      .slice(0, allowed)
      .map(({ fact }) => fact),
  )
  for (const fact of recurring) chosen.add(fact)

  return concepts.map((ofLecture) => {
    const slots: Slot[] = []
    const beyondGoal: Concept[] = []
    for (const concept of ofLecture) {
      const facts = concept.facts.filter((f) => chosen.has(f))
      if (facts.length === 0) beyondGoal.push(concept)
      const seen = new Map<string, number>()
      for (const fact of facts) {
        const roles = preset.plan[fact.kind]
        const turn = fact.exam ? 0 : (seen.get(fact.kind) ?? 0)
        if (!fact.exam) seen.set(fact.kind, turn + 1)
        const role =
          fact.kind === 'list' && fact.items === 2 ? 'name-two' : roles[turn % roles.length]!
        slots.push({ concept, fact, role })
      }
    }
    return { slots, beyondGoal }
  })
}
