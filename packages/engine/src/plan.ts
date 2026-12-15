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
  const recurring: { concept: Concept; fact: Fact }[] = []
  const recurringSet = new Set<Fact>()
  const candidates: { concept: Concept; fact: Fact }[] = []
  for (const concept of concepts.flat()) {
    if (concept.since === undefined) {
      candidates.push(...concept.facts.map((fact) => ({ concept, fact })))
      continue
    }
    const best = [...concept.facts]
      .sort((a, b) => asked(b) - asked(a) || worth(b) - worth(a))
      .slice(0, RECURRING_CARDS)
    for (const fact of best) {
      recurring.push({ concept, fact })
      recurringSet.add(fact)
    }
    candidates.push(
      ...concept.facts
        .filter((fact) => fact.exam && !recurringSet.has(fact))
        .map((fact) => ({ concept, fact })),
    )
  }
  const allowed = budget(
    goal,
    lectures.reduce((sum, l) => sum + l.slides, 0),
  )

  const state = new Map<
    Concept,
    { roleCounts: Map<Role, number>; kindTurns: Map<string, number> }
  >()
  const assignedRole = new Map<Fact, Role>()

  const pickRole = (concept: Concept, fact: Fact): Role | null => {
    let entry = state.get(concept)
    if (!entry) {
      entry = { roleCounts: new Map(), kindTurns: new Map() }
      state.set(concept, entry)
    }
    const roles = preset.plan[fact.kind]
    const turn = fact.exam ? 0 : (entry.kindTurns.get(fact.kind) ?? 0)
    const baseRole =
      fact.kind === 'list' && fact.items === 2 ? 'name-two' : roles[turn % roles.length]!
    const cap = preset.roleCaps?.[baseRole]
    const used = entry.roleCounts.get(baseRole) ?? 0
    let role: Role = baseRole
    if (cap !== undefined && used >= cap) {
      if (baseRole === 'diagram') role = 'definition'
      else if (!fact.exam) return null
    }
    if (!fact.exam) entry.kindTurns.set(fact.kind, turn + 1)
    entry.roleCounts.set(role, (entry.roleCounts.get(role) ?? 0) + 1)
    assignedRole.set(fact, role)
    return role
  }

  for (const { concept, fact } of recurring) pickRole(concept, fact)

  const sorted = candidates
    .map((entry, order) => ({ ...entry, order }))
    .sort(
      (a, b) => asked(b.fact) - asked(a.fact) || worth(b.fact) - worth(a.fact) || a.order - b.order,
    )
  let accepted = 0
  for (const { concept, fact } of sorted) {
    if (accepted >= allowed) break
    if (pickRole(concept, fact) !== null) accepted++
  }

  return concepts.map((ofLecture) => {
    const slots: Slot[] = []
    const beyondGoal: Concept[] = []
    for (const concept of ofLecture) {
      const before = slots.length
      for (const fact of concept.facts) {
        const role = assignedRole.get(fact)
        if (role) slots.push({ concept, fact, role })
      }
      if (slots.length === before) beyondGoal.push(concept)
    }
    return { slots, beyondGoal }
  })
}
