import type { Queryable } from "../types.ts";

export async function insertPriceWatch(
  q: Queryable,
  params: {
    id: string;
    userRef: string;
    origin: string;
    destination: string;
    month: string | null;
    thresholdEur: number;
  },
): Promise<void> {
  await q.query(
    "INSERT INTO price_watch (id, user_ref, origin, destination, month, threshold_eur) VALUES ($1, $2, $3, $4, $5, $6)",
    [params.id, params.userRef, params.origin, params.destination, params.month, params.thresholdEur],
  );
}

export async function listActiveWatchesByUser(q: Queryable, userRef: string): Promise<Record<string, unknown>[]> {
  return (
    await q.query(
      "SELECT id, origin, destination, month, threshold_eur, created_at FROM price_watch WHERE user_ref = $1 AND active = TRUE ORDER BY created_at",
      [userRef],
    )
  ).rows;
}

/** Deactivate a watch; ownership is enforced by the WHERE user_ref clause. Returns rows touched. */
export async function deactivatePriceWatch(q: Queryable, watchId: string, userRef: string): Promise<Record<string, unknown>[]> {
  return (
    await q.query(
      "UPDATE price_watch SET active = FALSE WHERE id = $1 AND user_ref = $2 RETURNING id",
      [watchId, userRef],
    )
  ).rows;
}
