import type { Queryable } from "../types.ts";

export async function routePriceHistory(
  q: Queryable,
  origin: string,
  destination: string,
  from?: string,
  to?: string,
): Promise<Record<string, unknown>[]> {
  const conditions = ["origin = $1", "destination = $2"];
  const params: unknown[] = [origin, destination];
  if (from) {
    conditions.push(`date >= $${params.length + 1}`);
    params.push(from);
  }
  if (to) {
    conditions.push(`date <= $${params.length + 1}`);
    params.push(to);
  }
  return (
    await q.query(
      `SELECT date, min_price FROM price_history WHERE ${conditions.join(" AND ")} ORDER BY date`,
      params,
    )
  ).rows;
}
