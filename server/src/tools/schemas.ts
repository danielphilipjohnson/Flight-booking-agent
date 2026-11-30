import { z } from "zod";
import type { OllamaToolSchema } from "../agent/ollama.ts";
import { parseHhmm } from "../agent/dates.ts";

export interface ToolContext {
  userRef: string;
  displayName?: string;
  sessionId?: string;
}

export interface ToolDef {
  name: string;
  description: string;
  schema: z.ZodTypeAny;
  requiresConfirmation?: boolean;
  /**
   * When true, a successful object result is attached as `payload` to the
   * `tool` stream event so the UI can render a structured card from it
   * (e.g. get_seat_map) instead of relying on model-typed prose.
   */
  returnsCard?: boolean;
  run: (args: never, ctx: ToolContext) => Promise<unknown>;
  toOllamaSchema: () => OllamaToolSchema;
}

export const searchFlightsInput = z.object({
  origin: z.string().min(2).max(40).describe("IATA code or city name, e.g. LHR or London"),
  destination: z.string().min(2).max(40).describe("IATA code or city name, e.g. LIS or Lisbon"),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "ISO date YYYY-MM-DD"),
  return_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "ISO date YYYY-MM-DD")
    .optional()
    .describe("Return date for a round trip; the tool also searches the reversed route on that day"),
});

export const searchFlexiblePricesInput = z.object({
  origin: z.string().min(2).max(40),
  destination: z.string().min(2).max(40),
  from_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "ISO date YYYY-MM-DD"),
  days: z.number().int().min(1).max(14).optional().describe("Window length in days, default 7"),
  class: z.enum(["economy", "business"]).optional(),
});

export const searchAnywhereInput = z.object({
  origin: z.string().min(2).max(40),
  from_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "ISO date YYYY-MM-DD").optional(),
  days: z.number().int().min(1).max(14).optional().describe("Window length in days, default 14"),
  max_price: z.number().min(0).optional().describe("Per-person price ceiling in EUR"),
});

export const searchInspirationInput = searchAnywhereInput.extend({
  theme: z.string().min(2).max(40).describe("beach/warm, city break, or skiing"),
});

export const filterOffersInput = z.object({
  max_price: z.number().min(0).optional().describe("Per-person price ceiling in EUR"),
  depart_after: z.string().regex(/^\d{2}:\d{2}$/, "HH:MM UTC").refine((v) => parseHhmm(v) !== null, "valid UTC time").optional(),
  depart_before: z.string().regex(/^\d{2}:\d{2}$/, "HH:MM UTC").refine((v) => parseHhmm(v) !== null, "valid UTC time").optional(),
  sort: z.enum(["best", "cheapest", "fastest"]).optional(),
  leg: z.enum(["outbound", "return"]).optional().describe("Which leg of a round-trip search to filter; default outbound"),
});

export const findFirstAvailableFlightInput = z.object({
  origin: z
    .string()
    .min(2)
    .max(40)
    .optional()
    .describe("IATA code or city name; omit together with destination to search every route"),
  destination: z
    .string()
    .min(2)
    .max(40)
    .optional()
    .describe("IATA code or city name; omit together with origin to search every route"),
  month: z
    .string()
    .regex(/^\d{4}-\d{2}$/, "ISO month YYYY-MM")
    .optional()
    .describe("Month to search, e.g. 2026-11; defaults to the current UTC month"),
  from_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "ISO date YYYY-MM-DD")
    .optional()
    .describe("Start of an explicit date range"),
  to_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "ISO date YYYY-MM-DD")
    .optional()
    .describe("End of an explicit date range, inclusive"),
  class: z.enum(["economy", "business"]).optional(),
});

export const getFlightDetailsInput = z.object({
  flight_id: z.string().uuid(),
});

export const listAvailableSeatsInput = z.object({
  flight_id: z.string().uuid(),
  class: z.enum(["economy", "business"]).optional(),
});

export const getSeatMapInput = z.object({
  flight_id: z.string().uuid(),
  class: z.enum(["economy", "business"]).optional().describe("Restrict the map to one cabin"),
});

export const trackPriceInput = z.object({
  origin: z.string().min(2).max(40).describe("IATA code or city name, e.g. LHR or London"),
  destination: z.string().min(2).max(40).describe("IATA code or city name, e.g. LIS or Lisbon"),
  threshold_eur: z.number().min(1).describe("Alert when the route's min available price drops to this EUR or below"),
  month: z.string().regex(/^\d{4}-\d{2}$/, "ISO month YYYY-MM").optional().describe("Restrict the watch to one month; omit for any date"),
});

export const removePriceWatchInput = z.object({
  watch_id: z.string().uuid(),
});

export const getPricePredictionInput = z.object({
  origin: z.string().min(2).max(40).describe("IATA code or city name"),
  destination: z.string().min(2).max(40).describe("IATA code or city name"),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "ISO date YYYY-MM-DD").optional().describe("Target date whose weekday average is compared"),
});

export const searchMultiCityInput = z.object({
  legs: z
    .array(
      z.object({
        origin: z.string().min(2).max(40).describe("IATA code or city name"),
        destination: z.string().min(2).max(40).describe("IATA code or city name"),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "ISO date YYYY-MM-DD"),
      }),
    )
    .min(2)
    .max(5)
    .describe("Ordered leg list, e.g. London->Paris on Dec 5 then Paris->Barcelona on Dec 8"),
});

export const listMyBookingsInput = z.object({});

export type SearchFlightsArgs = z.infer<typeof searchFlightsInput>;
export type SearchFlexiblePricesArgs = z.infer<typeof searchFlexiblePricesInput>;
export type SearchAnywhereArgs = z.infer<typeof searchAnywhereInput>;
export type SearchInspirationArgs = z.infer<typeof searchInspirationInput>;
export type FilterOffersArgs = z.infer<typeof filterOffersInput>;

export const holdSeatInput = z.object({
  flight_id: z.string().uuid(),
  seat_no: z.string().regex(/^([1-9]|1[0-2])[A-F]$/, "seat like 12A"),
  hold_minutes: z.number().int().min(1).max(60).optional(),
});

export const createBookingInput = z.object({
  hold_id: z.string().uuid(),
  passenger_name: z.string().min(1).max(100),
});

export const cancelBookingInput = z.object({
  booking_id: z.string().uuid(),
});

export function toolToOllamaSchema(def: {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}): OllamaToolSchema {
  return {
    type: "function",
    function: { name: def.name, description: def.description, parameters: def.parameters },
  };
}
