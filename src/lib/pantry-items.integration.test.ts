import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import * as schema from "@/db/schema";
import { households, itemLocations, locations, pantryItems } from "@/db/schema";
import { addLocation } from "./locations";
import {
  addPantryItem,
  adjustPantryItemQuantity,
  consumePantryItemQuantity,
  deletePantryItem,
  DuplicatePantryItemNameError,
  getPantryItem,
  listPantryItems,
  listPantryItemsToRestock,
  PantryItemInsufficientQuantityError,
  PantryItemNotFoundError,
  PantryItemUnitMismatchError,
  updatePantryItem,
} from "./pantry-items";

const TEST_USER_ID = "22222222-2222-2222-2222-222222222222";

// GoTrue owns and migrates auth.users itself — stub just enough of it here
// so the FK in our own migrations resolves (see
// household.integration.test.ts for the same pattern).
async function createTestDb() {
  const client = new PGlite();
  const db = drizzle(client, { schema });

  await client.exec(`
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (id uuid PRIMARY KEY);
    INSERT INTO auth.users (id) VALUES ('${TEST_USER_ID}');
  `);

  await migrate(db, {
    migrationsFolder: path.join(process.cwd(), "drizzle"),
  });

  const [household] = await db
    .insert(households)
    .values({ userId: TEST_USER_ID })
    .returning();

  return { client, db, householdId: household.id };
}

describe("pantry-items", () => {
  let client: PGlite;
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let householdId: string;

  beforeAll(async () => {
    ({ client, db, householdId } = await createTestDb());
  });

  beforeEach(async () => {
    // pantryItems first — deleting it cascades away any item_locations rows
    // still pointing at a location, so locations can be cleared cleanly
    // afterward.
    await db.delete(pantryItems);
    await db.delete(locations);
  });

  afterAll(async () => {
    await client.close();
  });

  it("creates a new row for a name the household doesn't already track, in the implicit unassigned bucket by default", async () => {
    const item = await addPantryItem(db, householdId, {
      name: "Rice",
      quantity: "2",
      unit: "kg",
    });

    expect(item).toMatchObject({ name: "Rice", quantity: "2", unit: "kg" });
    expect(item.buckets).toEqual([
      expect.objectContaining({ locationId: null, quantity: "2" }),
    ]);

    const rows = await listPantryItems(db, householdId);
    expect(rows).toHaveLength(1);
  });

  it("creates the item's quantity at the given location instead of unassigned", async () => {
    const pantry = await addLocation(db, householdId, "Pantry");

    const item = await addPantryItem(db, householdId, {
      name: "Rice",
      quantity: "2",
      unit: "kg",
      locationId: pantry.id,
    });

    expect(item.quantity).toBe("2");
    expect(item.buckets).toEqual([
      expect.objectContaining({
        locationId: pantry.id,
        locationName: "Pantry",
        quantity: "2",
      }),
    ]);
  });

  it("gives a new item added with quantity 0 its bucket row anyway", async () => {
    const item = await addPantryItem(db, householdId, {
      name: "Rice",
      quantity: "0",
      unit: "kg",
    });

    expect(item.buckets).toEqual([
      expect.objectContaining({ locationId: null, quantity: "0" }),
    ]);
  });

  it("increments the existing row's total when the name matches case-insensitively", async () => {
    await addPantryItem(db, householdId, {
      name: "Rice",
      quantity: "2",
      unit: "kg",
    });

    const incremented = await addPantryItem(db, householdId, {
      name: "RICE",
      quantity: "1.5",
      unit: "kg",
    });

    expect(incremented.quantity).toBe("3.5");

    const rows = await listPantryItems(db, householdId);
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe("Rice");
  });

  it("adds a second add at a different location as its own bucket, without touching the first", async () => {
    const pantry = await addLocation(db, householdId, "Pantry");

    await addPantryItem(db, householdId, {
      name: "Rice",
      quantity: "2",
      unit: "kg",
    });
    const item = await addPantryItem(db, householdId, {
      name: "Rice",
      quantity: "1",
      unit: "kg",
      locationId: pantry.id,
    });

    expect(item.quantity).toBe("3");
    expect(item.buckets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ locationId: null, quantity: "2" }),
        expect.objectContaining({ locationId: pantry.id, quantity: "1" }),
      ]),
    );
  });

  it("rejects the add when the name matches but the unit differs, leaving the existing item unchanged", async () => {
    await addPantryItem(db, householdId, {
      name: "Rice",
      quantity: "2",
      unit: "kg",
    });

    await expect(
      addPantryItem(db, householdId, {
        name: "RICE",
        quantity: "3",
        unit: "bag",
      }),
    ).rejects.toThrow(PantryItemUnitMismatchError);

    const rows = await listPantryItems(db, householdId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: "Rice", quantity: "2", unit: "kg" });
  });

  it("names the existing item's name and unit on the mismatch error", async () => {
    await addPantryItem(db, householdId, {
      name: "Rice",
      quantity: "2",
      unit: "kg",
    });

    await expect(
      addPantryItem(db, householdId, {
        name: "rice",
        quantity: "3",
        unit: "bag",
      }),
    ).rejects.toMatchObject({ itemName: "Rice", unit: "kg" });
  });

  it("still enforces the unit-match check when two adds under a brand-new name race for the insert", async () => {
    const [a, b] = await Promise.allSettled([
      addPantryItem(db, householdId, {
        name: "Oats",
        quantity: "2",
        unit: "kg",
      }),
      addPantryItem(db, householdId, {
        name: "Oats",
        quantity: "3",
        unit: "bag",
      }),
    ]);

    // Whichever add wins the race gets inserted; the loser retries as a
    // merge against a differently-unit'd row and must still be rejected
    // rather than silently summed — so exactly one of the two survives.
    const succeeded =
      a.status === "fulfilled" ? a : b.status === "fulfilled" ? b : null;
    const failed =
      a.status === "rejected" ? a : b.status === "rejected" ? b : null;
    if (!succeeded || !failed) {
      throw new Error("expected exactly one add to succeed and one to fail");
    }

    expect(failed.reason).toBeInstanceOf(PantryItemUnitMismatchError);

    const rows = await listPantryItems(db, householdId);
    const oats = rows.filter((row) => row.name === "Oats");
    expect(oats).toHaveLength(1);
    expect(oats[0].quantity).toBe(succeeded.value.quantity);
  });

  it("does not fold names for a different household", async () => {
    const [otherUser] = await db
      .insert(schema.authUsers)
      .values({ id: "33333333-3333-3333-3333-333333333333" })
      .returning();
    const [otherHousehold] = await db
      .insert(households)
      .values({ userId: otherUser.id })
      .returning();

    await addPantryItem(db, householdId, {
      name: "Rice",
      quantity: "2",
      unit: "kg",
    });
    await addPantryItem(db, otherHousehold.id, {
      name: "Rice",
      quantity: "5",
      unit: "kg",
    });

    const rows = await listPantryItems(db, householdId);
    expect(rows).toHaveLength(1);
    expect(rows[0].quantity).toBe("2");
  });

  it("enforces the (household_id, lower(name)) uniqueness constraint at the database level", async () => {
    await db
      .insert(pantryItems)
      .values({ householdId, name: "Rice", unit: "kg" });

    await expect(
      db.insert(pantryItems).values({ householdId, name: "RICE", unit: "kg" }),
    ).rejects.toThrow();
  });

  it("persists a minimum quantity when provided", async () => {
    const item = await addPantryItem(db, householdId, {
      name: "Rice",
      quantity: "2",
      unit: "kg",
      minimumQuantity: "1",
    });

    expect(item.minimumQuantity).toBe("1");
  });

  it("leaves minimum quantity null when omitted", async () => {
    const item = await addPantryItem(db, householdId, {
      name: "Rice",
      quantity: "2",
      unit: "kg",
    });

    expect(item.minimumQuantity).toBeNull();
  });

  it("does not change an existing item's minimum quantity when a same-name-and-unit add merges into it", async () => {
    await addPantryItem(db, householdId, {
      name: "Rice",
      quantity: "2",
      unit: "kg",
      minimumQuantity: "1",
    });

    const merged = await addPantryItem(db, householdId, {
      name: "RICE",
      quantity: "1",
      unit: "kg",
    });

    expect(merged.quantity).toBe("3");
    expect(merged.minimumQuantity).toBe("1");
  });

  it.each(["-1", "0"])(
    "enforces the minimum-quantity positive check constraint at the database level (%s)",
    async (minimumQuantity) => {
      await expect(
        db.insert(pantryItems).values({
          householdId,
          name: "Rice",
          unit: "kg",
          minimumQuantity,
        }),
      ).rejects.toThrow();
    },
  );

  it("lists items for a household ordered by creation", async () => {
    await addPantryItem(db, householdId, {
      name: "Rice",
      quantity: "1",
      unit: "kg",
    });
    await addPantryItem(db, householdId, {
      name: "Beans",
      quantity: "1",
      unit: "kg",
    });

    const rows = await listPantryItems(db, householdId);
    expect(rows.map((row) => row.name)).toEqual(["Rice", "Beans"]);
  });
});

describe("updatePantryItem", () => {
  let client: PGlite;
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let householdId: string;

  beforeAll(async () => {
    ({ client, db, householdId } = await createTestDb());
  });

  beforeEach(async () => {
    // pantryItems first — deleting it cascades away any item_locations rows
    // still pointing at a location, so locations can be cleared cleanly
    // afterward.
    await db.delete(pantryItems);
    await db.delete(locations);
  });

  afterAll(async () => {
    await client.close();
  });

  it("updates name, quantity, and unit", async () => {
    const item = await addPantryItem(db, householdId, {
      name: "Rice",
      quantity: "2",
      unit: "kg",
    });

    const updated = await updatePantryItem(db, householdId, item.id, {
      name: "Basmati rice",
      quantity: "5",
      unit: "g",
    });

    expect(updated).toMatchObject({
      name: "Basmati rice",
      quantity: "5",
      unit: "g",
    });
  });

  it("adds a relocated bucket onto what the target Location already holds, rather than overwriting it", async () => {
    const pantry = await addLocation(db, householdId, "Pantry");
    const garage = await addLocation(db, householdId, "Garage");
    const item = await addPantryItem(db, householdId, {
      name: "Pasta",
      quantity: "2",
      unit: "pack",
      locationId: pantry.id,
    });
    await addPantryItem(db, householdId, {
      name: "Pasta",
      quantity: "3",
      unit: "pack",
      locationId: garage.id,
    });

    const updated = await updatePantryItem(db, householdId, item.id, {
      name: "Pasta",
      quantity: "2",
      unit: "pack",
      locationId: garage.id,
      originalLocationId: pantry.id,
    });

    expect(updated?.quantity).toBe("5");
    expect(updated?.buckets).toEqual([
      expect.objectContaining({ locationId: garage.id, quantity: "5" }),
    ]);
  });

  it("updates the minimum quantity", async () => {
    const item = await addPantryItem(db, householdId, {
      name: "Rice",
      quantity: "2",
      unit: "kg",
      minimumQuantity: "1",
    });

    const updated = await updatePantryItem(db, householdId, item.id, {
      name: "Rice",
      quantity: "2",
      unit: "kg",
      minimumQuantity: "3",
    });

    expect(updated?.minimumQuantity).toBe("3");
  });

  it("clears the minimum quantity when the update omits it", async () => {
    const item = await addPantryItem(db, householdId, {
      name: "Rice",
      quantity: "2",
      unit: "kg",
      minimumQuantity: "1",
    });

    const updated = await updatePantryItem(db, householdId, item.id, {
      name: "Rice",
      quantity: "2",
      unit: "kg",
    });

    expect(updated?.minimumQuantity).toBeNull();
  });

  it("throws a DuplicatePantryItemNameError when the new name collides with another item", async () => {
    await addPantryItem(db, householdId, {
      name: "Rice",
      quantity: "2",
      unit: "kg",
    });
    const beans = await addPantryItem(db, householdId, {
      name: "Beans",
      quantity: "1",
      unit: "kg",
    });

    await expect(
      updatePantryItem(db, householdId, beans.id, {
        name: "rice",
        quantity: "1",
        unit: "kg",
      }),
    ).rejects.toThrow(DuplicatePantryItemNameError);
  });

  it("does not update an item belonging to a different household", async () => {
    const [otherUser] = await db
      .insert(schema.authUsers)
      .values({ id: "55555555-5555-5555-5555-555555555555" })
      .returning();
    const [otherHousehold] = await db
      .insert(households)
      .values({ userId: otherUser.id })
      .returning();

    const item = await addPantryItem(db, otherHousehold.id, {
      name: "Rice",
      quantity: "2",
      unit: "kg",
    });

    const updated = await updatePantryItem(db, householdId, item.id, {
      name: "Hijacked",
      quantity: "1",
      unit: "kg",
    });

    expect(updated).toBeUndefined();
  });
});

describe("deletePantryItem", () => {
  let client: PGlite;
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let householdId: string;

  beforeAll(async () => {
    ({ client, db, householdId } = await createTestDb());
  });

  beforeEach(async () => {
    // pantryItems first — deleting it cascades away any item_locations rows
    // still pointing at a location, so locations can be cleared cleanly
    // afterward.
    await db.delete(pantryItems);
    await db.delete(locations);
  });

  afterAll(async () => {
    await client.close();
  });

  it("removes the item entirely, cascading to its location buckets", async () => {
    const item = await addPantryItem(db, householdId, {
      name: "Rice",
      quantity: "2",
      unit: "kg",
    });

    const deleted = await deletePantryItem(db, householdId, item.id);

    expect(deleted?.id).toBe(item.id);
    expect(await getPantryItem(db, householdId, item.id)).toBeUndefined();

    const remainingBuckets = await db
      .select()
      .from(itemLocations)
      .where(eq(itemLocations.pantryItemId, item.id));
    expect(remainingBuckets).toHaveLength(0);
  });

  it("does not delete an item belonging to a different household", async () => {
    const [otherUser] = await db
      .insert(schema.authUsers)
      .values({ id: "66666666-6666-6666-6666-666666666666" })
      .returning();
    const [otherHousehold] = await db
      .insert(households)
      .values({ userId: otherUser.id })
      .returning();

    const item = await addPantryItem(db, otherHousehold.id, {
      name: "Rice",
      quantity: "2",
      unit: "kg",
    });

    const deleted = await deletePantryItem(db, householdId, item.id);

    expect(deleted).toBeUndefined();
    expect(await getPantryItem(db, otherHousehold.id, item.id)).toBeDefined();
  });
});

describe("adjustPantryItemQuantity", () => {
  let client: PGlite;
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let householdId: string;

  beforeAll(async () => {
    ({ client, db, householdId } = await createTestDb());
  });

  beforeEach(async () => {
    await db.delete(pantryItems);
    await db.delete(locations);
  });

  afterAll(async () => {
    await client.close();
  });

  it("reports the item with its new total alongside the delta actually applied", async () => {
    const item = await addPantryItem(db, householdId, {
      name: "Rice",
      quantity: "2",
      unit: "kg",
    });

    const result = await adjustPantryItemQuantity(
      db,
      householdId,
      item.id,
      null,
      "-5",
    );

    expect(result?.appliedDelta).toBe("-2");
    expect(result?.item).toMatchObject({
      id: item.id,
      name: "Rice",
      unit: "kg",
      quantity: "0",
    });
  });

  it("does not adjust an item belonging to a different household", async () => {
    const [otherUser] = await db
      .insert(schema.authUsers)
      .values({ id: "77777777-7777-7777-7777-777777777777" })
      .returning();
    const [otherHousehold] = await db
      .insert(households)
      .values({ userId: otherUser.id })
      .returning();
    const item = await addPantryItem(db, otherHousehold.id, {
      name: "Rice",
      quantity: "2",
      unit: "kg",
    });

    const result = await adjustPantryItemQuantity(
      db,
      householdId,
      item.id,
      null,
      "1",
    );

    expect(result).toBeUndefined();
    expect(
      (await getPantryItem(db, otherHousehold.id, item.id))?.quantity,
    ).toBe("2");
  });
});

describe("listPantryItemsToRestock", () => {
  let client: PGlite;
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let householdId: string;

  beforeAll(async () => {
    ({ client, db, householdId } = await createTestDb());
  });

  afterAll(async () => {
    await client.close();
  });

  it("lists Low stock and Out of stock items by creation, leaving out In stock and Empty ones", async () => {
    const seed = [
      { name: "Eggs", quantity: "0", minimumQuantity: "6" },
      { name: "Rice", quantity: "1", minimumQuantity: "1" },
      { name: "Saffron", quantity: "0" },
      { name: "Milk", quantity: "0.5", minimumQuantity: "2" },
      { name: "Salt", quantity: "1" },
      { name: "Butter", quantity: "0", minimumQuantity: "1" },
    ];
    for (const item of seed) {
      await addPantryItem(db, householdId, { ...item, unit: "count" });
    }

    const items = await listPantryItemsToRestock(db, householdId);

    expect(items.map((item) => item.name)).toEqual(["Eggs", "Milk", "Butter"]);
  });
});

describe("consumePantryItemQuantity", () => {
  let client: PGlite;
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let householdId: string;

  beforeAll(async () => {
    ({ client, db, householdId } = await createTestDb());
  });

  beforeEach(async () => {
    await db.delete(pantryItems);
    await db.delete(locations);
  });

  afterAll(async () => {
    await client.close();
  });

  function addRice(quantity: string, locationId?: string) {
    return addPantryItem(db, householdId, {
      name: "Rice",
      quantity,
      unit: "kg",
      locationId,
    });
  }

  it("finds the item by name regardless of case and surrounding space", async () => {
    const item = await addRice("2");

    const consumed = await consumePantryItemQuantity(
      db,
      householdId,
      " rICE ",
      "0.5",
    );

    expect(consumed).toMatchObject({
      id: item.id,
      name: "Rice",
      quantity: "1.5",
    });
  });

  it("can take everything that is available, keeping the item", async () => {
    await addRice("0.1");
    await addRice("0.2");

    const consumed = await consumePantryItemQuantity(
      db,
      householdId,
      "Rice",
      "0.3",
    );

    expect(Number(consumed.quantity)).toBe(0);
    expect(await listPantryItems(db, householdId)).toHaveLength(1);
  });

  it("takes only from the unassigned bucket", async () => {
    const fridge = await addLocation(db, householdId, "Fridge");
    await addRice("2");
    await addRice("5", fridge.id);

    const consumed = await consumePantryItemQuantity(
      db,
      householdId,
      "Rice",
      "2",
    );

    expect(consumed.quantity).toBe("5");
    expect(consumed.buckets).toContainEqual({
      locationId: fridge.id,
      locationName: "Fridge",
      quantity: "5",
    });
  });

  it("rejects more than the unassigned bucket holds, changing nothing", async () => {
    const fridge = await addLocation(db, householdId, "Fridge");
    const item = await addRice("2");
    await addRice("5", fridge.id);

    const error = await consumePantryItemQuantity(
      db,
      householdId,
      "rice",
      "3",
    ).catch((error) => error);

    expect(error).toBeInstanceOf(PantryItemInsufficientQuantityError);
    expect(error).toMatchObject({
      itemName: "Rice",
      unit: "kg",
      available: "2",
    });
    expect((await getPantryItem(db, householdId, item.id))?.quantity).toBe("7");
  });

  it("has nothing available when all of the item is at Locations", async () => {
    const fridge = await addLocation(db, householdId, "Fridge");
    await addRice("5", fridge.id);

    await expect(
      consumePantryItemQuantity(db, householdId, "Rice", "1"),
    ).rejects.toMatchObject({ available: "0" });
  });

  it("doesn't let simultaneous consumes together take more than is available", async () => {
    const item = await addRice("5");

    const results = await Promise.allSettled(
      Array.from({ length: 4 }, () =>
        consumePantryItemQuantity(db, householdId, "Rice", "2"),
      ),
    );

    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(
      2,
    );
    expect((await getPantryItem(db, householdId, item.id))?.quantity).toBe("1");
  });

  it("rejects a name only another household tracks", async () => {
    const [otherUser] = await db
      .insert(schema.authUsers)
      .values({ id: "88888888-8888-8888-8888-888888888888" })
      .returning();
    const [otherHousehold] = await db
      .insert(households)
      .values({ userId: otherUser.id })
      .returning();
    const item = await addPantryItem(db, otherHousehold.id, {
      name: "Rice",
      quantity: "2",
      unit: "kg",
    });

    await expect(
      consumePantryItemQuantity(db, householdId, "Rice", "1"),
    ).rejects.toBeInstanceOf(PantryItemNotFoundError);
    expect(
      (await getPantryItem(db, otherHousehold.id, item.id))?.quantity,
    ).toBe("2");
  });
});
