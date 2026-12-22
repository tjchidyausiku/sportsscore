/** Where an `equations.invalid` error points: the column and the 0-based offset into its expression. */
export interface EquationProblem {
  column: string;
  position: number;
}

/**
 * Reads `ApiError.details` of an `equations.invalid` error. The details are
 * `unknown`, so anything that is not a column name with a whole, non-negative
 * position is null rather than trusted.
 */
export function equationProblem(details: unknown): EquationProblem | null {
  if (typeof details !== 'object' || details === null) return null;
  const { column, position } = details as Record<string, unknown>;
  if (typeof column !== 'string') return null;
  if (typeof position !== 'number' || !Number.isInteger(position) || position < 0) return null;
  return { column, position };
}
