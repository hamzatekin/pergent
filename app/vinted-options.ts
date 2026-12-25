// The /vinted page's options, shared by its route (which validates the URL) and its form (which builds
// it). Kept out of src/vinted.ts so the browser bundle does not carry the collector; its SIZE_IDS,
// CONDITION_IDS and KINDS are the same filters, so keep the keys here in step with them.
export const SIZES = ["XS", "S", "M", "L", "XL", "XXL", "XXXL"] as const;
// The reader's usual waist and UK shoe size (the "My sizes" form): the ones src/vinted.ts sizeId knows.
export const WAISTS = ["W26", "W27", "W28", "W29", "W30", "W31", "W32", "W33", "W34", "W36", "W38", "W40", "W42"] as const;
export const SHOES = Array.from({ length: 17 }, (_, n) => String(5 + n / 2));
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
// A keyword search's size: a letter, or the waist or shoe size one of an ask's searches was run with.
export const isSize = (v: unknown): v is string => [...SIZES, ...WAISTS, ...SHOES].includes(String(v));
export const isCondition = (v: unknown): v is string => CONDITIONS.some(([key]) => key === String(v) && key !== "");
export const isKind = (v: unknown): v is string => KINDS.some(([key]) => key === String(v));
export const isDepth = (v: unknown): v is Depth => DEPTHS.some(([key]) => key === String(v));
