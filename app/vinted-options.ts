// The /vinted page's options, shared by its route (which validates the URL) and its form (which builds
// it). Kept out of src/vinted.ts so the browser bundle does not carry the collector; its SIZE_IDS,
// CONDITION_IDS and KINDS are the same filters, so keep the keys here in step with them.
export const SIZES = ["XS", "S", "M", "L", "XL", "XXL", "XXXL"] as const;
export const CONDITIONS = [
  ["", "Any condition"],
  ["new", "New"],
  ["near_new", "Very good or new"],
  ["very_good", "Very good"],
  ["good", "Good"],
  ["satisfactory", "Satisfactory"],
] as const;
export const KINDS = [
  ["any", "Anything"],
  ["knitwear", "Knitwear"],
  ["shirts", "Shirts & polos"],
  ["trousers", "Trousers"],
  ["outerwear", "Outerwear"],
] as const;
export const DEPTHS = [
  ["quick", "Quick"],
  ["normal", "Normal"],
  ["thorough", "Thorough"],
] as const;
export type Depth = (typeof DEPTHS)[number][0];
export const isSize = (v: unknown): v is (typeof SIZES)[number] => SIZES.includes(String(v) as (typeof SIZES)[number]);
export const isCondition = (v: unknown): v is string => CONDITIONS.some(([key]) => key === String(v) && key !== "");
export const isKind = (v: unknown): v is string => KINDS.some(([key]) => key === String(v));
export const isDepth = (v: unknown): v is Depth => DEPTHS.some(([key]) => key === String(v));
