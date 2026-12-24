export const PANTRY_ITEM_UNITS = [
  "count",
  "g",
  "kg",
  "ml",
  "l",
  "box",
  "bag",
  "pack",
] as const;

export type PantryItemUnit = (typeof PANTRY_ITEM_UNITS)[number];

export function isPantryItemUnit(value: string): value is PantryItemUnit {
  return (PANTRY_ITEM_UNITS as readonly string[]).includes(value);
}

// Used to compare item names case-insensitively (ADR 0001) — trims
// incidental whitespace too, so " Rice" and "rice " are treated the same.
export function normalizePantryItemName(name: string): string {
  return name.trim().toLowerCase();
}

// Search (CONTEXT.md): every whitespace-separated word of the query must
// appear somewhere in the name, in any order. Case-insensitive but not
// accent-insensitive — å, ä and ö are letters of their own in Swedish, so
// "mjolk" must not find "Mjölk". NFC folds composed and decomposed forms of
// the same letter together, which is a different thing from ignoring
// accents. Not typo-tolerant, no ranking.
export function matchesPantrySearch(name: string, query: string): boolean {
  const words = foldForSearch(query).split(/\s+/).filter(Boolean);
  const haystack = foldForSearch(name);
  return words.every((word) => haystack.includes(word));
}

function foldForSearch(text: string): string {
  return text.normalize("NFC").toLowerCase();
}

// Quantity is stored as Drizzle's numeric-as-string (see src/db/schema/app.ts)
// to avoid float precision loss, so validation stays string-based rather than
// round-tripping the value through `Number`. Requires a leading digit (no
// negative sign, no bare ".5", no scientific notation) so "reject negative
// quantities" is enforced by the pattern itself rather than a separate check.
const QUANTITY_PATTERN = /^\d+(\.\d+)?$/;

export function parseQuantity(raw: string): string | null {
  const trimmed = raw.trim();
  return QUANTITY_PATTERN.test(trimmed) ? trimmed : null;
}

// How much one scan of a Barcode registration is (ADR 0007's amendment):
// a quantity, and positive to match quantity_per_scan's check constraint.
export function parseQuantityPerScan(raw: string): string | null {
  const parsed = parseQuantity(raw);
  return parsed !== null && Number(parsed) > 0 ? parsed : null;
}

// A unit as a suffix after a bare amount field — "count" reads as "items"
// there, where formatQuantity would show nothing at all.
export function amountSuffixLabel(unit: PantryItemUnit): string {
  return unit === "count" ? "items" : unit;
}

// One scannable number per row (ADR 0004) — the unit-less "count" default
// postfixes nothing, every other unit postfixes its label.
export function formatQuantity(quantity: string, unit: PantryItemUnit): string {
  const amount = Number(quantity).toString();
  return unit === "count" ? amount : `${amount} ${unit}`;
}

// incrementQuantity/decrementQuantity are the client's optimistic ± update
// only (signed-in-home.tsx) — plain Number arithmetic for display, replaced
// by the server's exact numeric result (quantity.ts adjustBucket) on
// revalidate.
export function incrementQuantity(quantity: string): string {
  return (Number(quantity) + 1).toString();
}

// Floors at zero (PER-226), same as the server's adjustBucket.
export function decrementQuantity(quantity: string): string {
  const next = Number(quantity) - 1;
  return next > 0 ? next.toString() : "0";
}

export type PantrySortColumn = "name" | "amount";
export type PantrySortDirection = "ascending" | "descending";
export type PantrySortState = {
  column: PantrySortColumn;
  direction: PantrySortDirection;
} | null;

// Three-state cycle per header (ADR 0004, PER-249): ascending -> descending
// -> default (null), one column active at a time. Switching columns always
// restarts at ascending regardless of the previous column's direction.
export function nextPantrySortState(
  current: PantrySortState,
  column: PantrySortColumn,
): PantrySortState {
  if (!current || current.column !== column) {
    return { column, direction: "ascending" };
  }
  return current.direction === "ascending"
    ? { column, direction: "descending" }
    : null;
}

type SortableItem = { name: string; quantity: string };

// Amount sorts by the raw numeric quantity only, ignoring unit (ADR 0004) —
// units carry no conversion behavior, so there's no meaningful cross-unit
// order. Ties fall back to the incoming order via Array#sort's guaranteed
// stability, which is the default createdAt-ascending order items already
// arrive in from the server query — no explicit tiebreak needed.
export function sortPantryItems<T extends SortableItem>(
  items: T[],
  sortState: PantrySortState,
): T[] {
  if (!sortState) {
    return items;
  }
  const sign = sortState.direction === "ascending" ? 1 : -1;
  // "accent" sensitivity is case-insensitive but keeps accented letters
  // distinct from their unaccented base (unlike "base", which would also
  // fold e.g. Swedish "a" and "ä" together) — matching the ticket's
  // "case-insensitive" (not "diacritic-insensitive") requirement.
  const compare: (a: T, b: T) => number =
    sortState.column === "name"
      ? (a, b) =>
          a.name.localeCompare(b.name, undefined, { sensitivity: "accent" })
      : (a, b) => Number(a.quantity) - Number(b.quantity);
  return [...items].sort((a, b) => compare(a, b) * sign);
}

export type PantryItemFormInput = {
  name: string;
  quantity: string;
  unit: PantryItemUnit;
  // Optional so existing callers that don't care about the threshold (e.g.
  // most add/adjust call sites) don't have to spell out "unset" — callers
  // that omit it get the same "no threshold" behavior as passing null.
  minimumQuantity?: string | null;
  // Which (item, location) bucket `quantity` applies to (ADR 0005) — null
  // (and omitted) means the implicit unassigned bucket, the form's default.
  locationId?: string | null;
  // Only meaningful to updatePantryItem: the bucket this submission is
  // editing, as it was when the form opened — null for the implicit
  // unassigned bucket, undefined for an add (addPantryItem never reads
  // this). Lets an edit that changes `locationId` move that one bucket's
  // row to the new location instead of leaving a stale duplicate behind at
  // the old one — see updatePantryItem's comment.
  originalLocationId?: string | null;
};

export type ParsePantryItemInputResult =
  { ok: true; value: PantryItemFormInput } | { ok: false; error: string };

export function parsePantryItemInput(
  formData: FormData,
): ParsePantryItemInputResult {
  const rawName = formData.get("name");
  const name = typeof rawName === "string" ? rawName.trim() : "";
  if (!name) {
    return { ok: false, error: "Name is required." };
  }

  const rawQuantity = formData.get("quantity");
  const quantity =
    typeof rawQuantity === "string" ? parseQuantity(rawQuantity) : null;
  if (quantity === null) {
    return {
      ok: false,
      error: "Quantity must be zero or a positive number.",
    };
  }

  const rawUnit = formData.get("unit");
  const unit =
    typeof rawUnit === "string" && rawUnit !== "" ? rawUnit : "count";
  if (!isPantryItemUnit(unit)) {
    return { ok: false, error: "Choose a valid unit." };
  }

  // Blank input leaves the minimum unset (CONTEXT.md "Minimum quantity")
  // rather than being rejected — only a non-blank, invalid value is a
  // validation error. Zero is rejected (PER-325): "the least you want on
  // hand" of nothing means you don't restock it, which is what unset says.
  const rawMinimumQuantity = formData.get("minimumQuantity");
  let minimumQuantity: string | null = null;
  if (typeof rawMinimumQuantity === "string" && rawMinimumQuantity.trim()) {
    minimumQuantity = parseQuantity(rawMinimumQuantity);
    if (minimumQuantity === null || Number(minimumQuantity) === 0) {
      return {
        ok: false,
        error: "Minimum quantity must be a positive number.",
      };
    }
  }

  // Blank/missing means the implicit unassigned bucket (ADR 0005) — the
  // combobox's hidden input only ever carries a real location id or "".
  const rawLocationId = formData.get("locationId");
  const locationId =
    typeof rawLocationId === "string" && rawLocationId !== ""
      ? rawLocationId
      : null;

  // Absent entirely for an add (ItemForm only renders this hidden field in
  // edit mode) — parses to null either way, which addPantryItem never
  // reads, so the ambiguity between "add" and "editing the unassigned
  // bucket" doesn't matter here.
  const rawOriginalLocationId = formData.get("originalLocationId");
  const originalLocationId =
    typeof rawOriginalLocationId === "string" && rawOriginalLocationId !== ""
      ? rawOriginalLocationId
      : null;

  return {
    ok: true,
    value: {
      name,
      quantity,
      unit,
      minimumQuantity,
      locationId,
      originalLocationId,
    },
  };
}

export const STOCK_STATUSES = [
  "in-stock",
  "low-stock",
  "out-of-stock",
  "empty",
] as const;

export type PantryItemStockStatus = (typeof STOCK_STATUSES)[number];

// Answers "do I need to restock this?" (CONTEXT.md "Stock status", ADR 0004
// as amended by PER-325) — mutually exclusive by construction. A zeroed
// item is out of stock only if the household restocks it (a minimum is
// set), otherwise merely empty; at exactly the minimum is still in stock.
export function getPantryItemStockStatus(
  quantity: string,
  minimumQuantity: string | null,
): PantryItemStockStatus {
  if (Number(quantity) === 0) {
    return minimumQuantity === null ? "empty" : "out-of-stock";
  }
  if (minimumQuantity !== null && Number(quantity) < Number(minimumQuantity)) {
    return "low-stock";
  }
  return "in-stock";
}

// The user-facing name of each status, shared by the row's sr-only label
// and the status filter's checkboxes.
export const STOCK_STATUS_LABELS: Record<PantryItemStockStatus, string> = {
  "in-stock": "In stock",
  "low-stock": "Low stock",
  "out-of-stock": "Out of stock",
  empty: "Empty",
};

export type PantryStatusFilter = Record<PantryItemStockStatus, boolean>;

export const DEFAULT_STATUS_FILTER: PantryStatusFilter = {
  "in-stock": true,
  "low-stock": true,
  "out-of-stock": true,
  empty: true,
};

export function isDefaultStatusFilter(filter: PantryStatusFilter): boolean {
  return Object.values(filter).every(Boolean);
}

export function activeStatusFilterCount(filter: PantryStatusFilter): number {
  return Object.values(filter).filter(Boolean).length;
}

// Restores a status filter persisted to localStorage, falling back to the
// default for anything unreadable. A filter saved before PER-325 has no
// "empty" key — its three values are kept and Empty starts checked, rather
// than discarding the household's choice.
export function parseStoredStatusFilter(
  raw: string | null,
): PantryStatusFilter {
  if (!raw) {
    return DEFAULT_STATUS_FILTER;
  }
  let parsed: Partial<Record<PantryItemStockStatus, unknown>> | null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return DEFAULT_STATUS_FILTER;
  }
  if (
    typeof parsed?.["in-stock"] !== "boolean" ||
    typeof parsed["low-stock"] !== "boolean" ||
    typeof parsed["out-of-stock"] !== "boolean"
  ) {
    return DEFAULT_STATUS_FILTER;
  }
  return {
    "in-stock": parsed["in-stock"],
    "low-stock": parsed["low-stock"],
    "out-of-stock": parsed["out-of-stock"],
    empty: typeof parsed.empty === "boolean" ? parsed.empty : true,
  };
}

type StatusFilterableItem = {
  quantity: string;
  minimumQuantity: string | null;
};

// A pure client-side transform over the fetched row list (ADR 0004,
// PER-251), composing with sortPantryItems the same way PER-249's sort
// does — neither is a server query.
export function filterPantryItemsByStatus<T extends StatusFilterableItem>(
  items: T[],
  filter: PantryStatusFilter,
): T[] {
  return items.filter(
    (item) =>
      filter[getPantryItemStockStatus(item.quantity, item.minimumQuantity)],
  );
}
