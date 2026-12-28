import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { db } from "@/db/client";
import {
  formatQuantity,
  getPantryItemStockStatus,
  PANTRY_ITEM_UNITS,
  STOCK_STATUSES,
} from "@/lib/pantry-item";
import {
  addPantryItem,
  consumePantryItemQuantity,
  listPantryItems,
  listPantryItemsToRestock,
  PantryItemInsufficientQuantityError,
  PantryItemNotFoundError,
  PantryItemUnitMismatchError,
  type PantryItemWithLocations,
} from "@/lib/pantry-items";
import { ExpectedToolError, runTool } from "./run-tool";

// The shape every tool returns a pantry item in (ADR 0010): the total with
// no Location breakdown, and no internal ids.
const pantryItemSchema = z.object({
  name: z.string(),
  quantity: z.number(),
  unit: z.enum(PANTRY_ITEM_UNITS),
  minimumQuantity: z.number().nullable(),
  status: z.enum(STOCK_STATUSES),
});

const pantryItemListSchema = z.object({ items: z.array(pantryItemSchema) });

const nameSchema = z.string().trim().min(1, "Name is required.");
const amountSchema = z.number().positive("Amount must be a positive number.");

const REPEAT_WARNING =
  "Repeating a call counts twice, so if it's unclear whether a call went through, check list_pantry_items before repeating it.";

function toToolItem(
  item: PantryItemWithLocations,
): z.infer<typeof pantryItemSchema> {
  return {
    name: item.name,
    quantity: Number(item.quantity),
    unit: item.unit,
    minimumQuantity:
      item.minimumQuantity === null ? null : Number(item.minimumQuantity),
    status: getPantryItemStockStatus(item.quantity, item.minimumQuantity),
  };
}

// What the chat app is told when a write breaks a pantry rule, mirroring the
// app's own copy (ADR 0010). Anything else is left for runTool to handle.
function toToolError(error: unknown): unknown {
  if (error instanceof PantryItemUnitMismatchError) {
    return new ExpectedToolError(
      "unit-mismatch",
      `${error.itemName} is already tracked in ${error.unit}. Enter this amount in ${error.unit}, or edit the item in the app to change its unit.`,
    );
  }
  if (error instanceof PantryItemNotFoundError) {
    return new ExpectedToolError(
      "not-found",
      `No pantry item named '${error.requestedName}'. Check the name and try again.`,
    );
  }
  if (error instanceof PantryItemInsufficientQuantityError) {
    return new ExpectedToolError(
      "insufficient-quantity",
      `Only ${formatQuantity(error.available, error.unit)} of ${error.itemName} available to consume. If more is shown in the app, some of it may be assigned to a Location and isn't reachable from here — adjust it in the app instead.`,
    );
  }
  return error;
}

// One server per request (the endpoint is stateless), bound to the one
// household its token belongs to.
export function createMcpServer(householdId: string): McpServer {
  const server = new McpServer({ name: "hyllan", version: "1.0.0" });

  const runListing = (
    tool: string,
    list: () => Promise<PantryItemWithLocations[]>,
  ) =>
    runTool(
      { tool, kind: "read", householdId, outputSchema: pantryItemListSchema },
      async () => ({ items: (await list()).map(toToolItem) }),
    );

  const runWrite = (
    tool: string,
    write: () => Promise<PantryItemWithLocations>,
  ) =>
    runTool(
      { tool, kind: "write", householdId, outputSchema: pantryItemSchema },
      async () => {
        try {
          return toToolItem(await write());
        } catch (error) {
          throw toToolError(error);
        }
      },
    );

  server.registerTool(
    "list_pantry_items",
    {
      title: "List pantry items",
      description:
        "List everything in the household's pantry. quantity is the item's total, in its own unit. minimumQuantity is the least the household wants on hand, or null if they don't restock the item. status says whether it needs restocking: low-stock (below the minimum) and out-of-stock (none left) do; in-stock and empty (none left, but not restocked) don't.",
      outputSchema: pantryItemListSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    () =>
      runListing("list_pantry_items", () => listPantryItems(db, householdId)),
  );

  server.registerTool(
    "list_items_to_restock",
    {
      title: "List items to restock",
      description:
        "Lists the pantry items that need restocking: those that are Low stock or Out of stock. Items with no minimum quantity are never included.",
      outputSchema: pantryItemListSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    () =>
      runListing("list_items_to_restock", () =>
        listPantryItemsToRestock(db, householdId),
      ),
  );

  server.registerTool(
    "add_pantry_item_quantity",
    {
      title: "Add to a pantry item",
      description: `Add an amount of a pantry item, found by name regardless of case. An unknown name creates the item, with no minimum quantity. unit must be the one the item is already tracked in; it defaults to count. Returns the updated item, where quantity is its new total. ${REPEAT_WARNING}`,
      inputSchema: z.object({
        name: nameSchema,
        amount: amountSchema,
        unit: z.enum(PANTRY_ITEM_UNITS).default("count"),
      }),
      outputSchema: pantryItemSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    ({ name, amount, unit }) =>
      runWrite("add_pantry_item_quantity", () =>
        addPantryItem(db, householdId, {
          name,
          quantity: String(amount),
          unit,
        }),
      ),
  );

  server.registerTool(
    "consume_pantry_item_quantity",
    {
      title: "Consume a pantry item",
      description: `Take an amount of a pantry item, in the item's own unit, found by name regardless of case. Fails without changing anything if the name is unknown or less than the amount is available. Amounts assigned to a Location aren't available here. Returns the updated item, where quantity is its new total. ${REPEAT_WARNING}`,
      inputSchema: z.object({ name: nameSchema, amount: amountSchema }),
      outputSchema: pantryItemSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    ({ name, amount }) =>
      runWrite("consume_pantry_item_quantity", () =>
        consumePantryItemQuantity(db, householdId, name, String(amount)),
      ),
  );

  return server;
}
