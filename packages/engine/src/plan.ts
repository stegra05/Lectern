import { GOAL_PRESETS, RECURRING_CARDS, type CardKind, type Goal } from './cards/model.ts'
import type { Concept, Fact, Topic } from './course.ts'

const WORTH_UNKNOWN = 2

export interface Slot {
  concept: Concept
  fact: Fact
  kind: CardKind
}

export interface Plan {
  slots: Slot[]
  beyondGoal: Concept[]
}

export function budget(goal: Goal, slides: number): number {
  return Math.ceil(GOAL_PRESETS[goal].cardsPerSlide * slides)
}

const worth = (fact: Fact) => fact.worth ?? WORTH_UNKNOWN

export function plan(lectures: { topics: Topic[]; slides: number }[], goal: Goal): Plan[] {
  const concepts = lectures.map((lecture) => lecture.topics.flatMap((topic) => topic.concepts))
  const recurring = new Set<Fact>()
  const candidates: Fact[] = []
  for (const concept of concepts.flat()) {
    if (concept.since === undefined) {
      candidates.push(...concept.facts)
      continue
    }
    const best = [...concept.facts].sort((a, b) => worth(b) - worth(a)).slice(0, RECURRING_CARDS)
    for (const fact of best) recurring.add(fact)
  }

  const allowed = budget(
    goal,
    lectures.reduce((sum, lecture) => sum + lecture.slides, 0),
  )
  const chosen = new Set(
    [...candidates]
      .map((fact, order) => ({ fact, order }))
      .sort((a, b) => worth(b.fact) - worth(a.fact) || a.order - b.order)
      .slice(0, allowed)
      .map(({ fact }) => fact),
  )
  for (const fact of recurring) chosen.add(fact)

  return concepts.map((ofLecture) => {
    const slots: Slot[] = []
    const beyondGoal: Concept[] = []
    for (const concept of ofLecture) {
      const facts = concept.facts.filter((fact) => chosen.has(fact))
      if (facts.length === 0) beyondGoal.push(concept)
      for (const fact of facts) {
        const kind: CardKind = fact.items && fact.items >= 3 ? 'cloze' : 'qa'
        slots.push({ concept, fact, kind })
      }
    }
    return { slots, beyondGoal }
  })
}
