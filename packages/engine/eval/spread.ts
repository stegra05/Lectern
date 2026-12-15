/** Mean, sample standard deviation, min/max, and 95% believable difference over repeated runs. */

export interface Spread {
  mean: number
  sd: number
  min: number
  max: number
}

export function spread(values: number[]): Spread {
  if (values.length < 2) throw new Error('A spread needs at least two runs.')
  const mean = values.reduce((sum, v) => sum + v, 0) / values.length
  const squares = values.reduce((sum, v) => sum + (v - mean) ** 2, 0)
  return {
    mean,
    sd: Math.sqrt(squares / (values.length - 1)),
    min: Math.min(...values),
    max: Math.max(...values),
  }
}

export const believable = (sd: number, runs: number) => 2 * sd * Math.sqrt(2 / runs)
