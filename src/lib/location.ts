// Used to compare location names case-insensitively (ADR 0005, same rule as
// normalizePantryItemName) — trims incidental whitespace too.
export function normalizeLocationName(name: string): string {
  return name.trim().toLowerCase();
}

export type LocationOption = { id: string; name: string };

// A pantry item's quantity at one Location, or (locationId null) at the
// implicit unassigned bucket (ADR 0005, CONTEXT.md "Location").
export type PantryItemBucket = {
  locationId: string | null;
  locationName: string | null;
  quantity: string;
};

// Sentinel key for the unassigned bucket in filter/hidden-key sets — a
// location's real id (a uuid) can never collide with it.
export const UNASSIGNED_KEY = "unassigned";

export function bucketKey(bucket: Pick<PantryItemBucket, "locationId">) {
  return bucket.locationId ?? UNASSIGNED_KEY;
}

// Zero when the item has no unassigned row.
export function unassignedQuantity(buckets: PantryItemBucket[]): string {
  return buckets.find((bucket) => bucket.locationId === null)?.quantity ?? "0";
}

// The buckets an item's row-expansion UI should treat as "holding
// quantity": every bucket with a positive amount, unassigned always last
// regardless of amount. An item with nothing positive anywhere (freshly
// zeroed) still needs exactly one addressable bucket for its top-level +/-
// to act on, so it falls back to the item's actual unassigned row (or a
// zero placeholder if that row doesn't exist) rather than an empty list.
export function activeBuckets(buckets: PantryItemBucket[]): PantryItemBucket[] {
  const positive = buckets.filter((bucket) => Number(bucket.quantity) > 0);
  if (positive.length === 0) {
    return [
      {
        locationId: null,
        locationName: null,
        quantity: unassignedQuantity(buckets),
      },
    ];
  }
  return [
    ...positive.filter((bucket) => bucket.locationId !== null),
    ...positive.filter((bucket) => bucket.locationId === null),
  ];
}

// The chevron/expansion condition (ticket PER-288): more than one bucket
// (including Unassigned) actually holding quantity.
export function isMultiLocation(buckets: PantryItemBucket[]): boolean {
  return activeBuckets(buckets).length > 1;
}

// The bucket keys (see bucketKey) a location filter should treat this item
// as belonging to.
export function involvedLocationKeys(buckets: PantryItemBucket[]): string[] {
  return activeBuckets(buckets).map(bucketKey);
}

// Active buckets not hidden by the location filter — used to render an
// item's sub-rows (by-item view) without also hiding the whole item, which
// is a separate, item-level check (involvedLocationKeys intersected with
// the visible key set).
export function visibleActiveBuckets(
  buckets: PantryItemBucket[],
  hiddenKeys: ReadonlySet<string>,
): PantryItemBucket[] {
  return activeBuckets(buckets).filter(
    (bucket) => !hiddenKeys.has(bucketKey(bucket)),
  );
}

export function isDefaultLocationFilter(
  hiddenKeys: ReadonlySet<string>,
): boolean {
  return hiddenKeys.size === 0;
}

// Stock take's stock-to-shelf walkthrough list (CONTEXT.md "Stock take",
// PER-265): every item with a positive recorded quantity at `locationId`,
// alphabetical by name — snapshot this once when a walkthrough starts, since
// the list itself must stay fixed for the rest of the pass.
export function pantryItemsAtLocation<
  T extends { name: string; buckets: PantryItemBucket[] },
>(items: T[], locationId: string): T[] {
  return items
    .filter((item) => {
      const bucket = item.buckets.find(
        (candidate) => candidate.locationId === locationId,
      );
      return bucket !== undefined && Number(bucket.quantity) > 0;
    })
    .sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: "accent" }),
    );
}

// An item's recorded quantity at one Location, or "0" if it has no bucket
// there yet — shelf-to-stock's "0 if none" prefill (PER-265).
export function quantityAtLocation(
  buckets: Pick<PantryItemBucket, "locationId" | "quantity">[],
  locationId: string,
): string {
  return (
    buckets.find((bucket) => bucket.locationId === locationId)?.quantity ?? "0"
  );
}

// An item's displayed total (CONTEXT.md "Quantity") — the sum of every
// bucket it holds, shared by the server (quantity.ts) and the client's
// optimistic-update path (signed-in-home.tsx) so both compute it the same
// way.
export function bucketsTotal(
  buckets: Pick<PantryItemBucket, "quantity">[],
): string {
  return buckets
    .reduce((sum, bucket) => sum + Number(bucket.quantity), 0)
    .toString();
}
