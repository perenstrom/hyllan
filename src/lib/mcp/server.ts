import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { db } from "@/db/client";
import {
  getPantryItemStockStatus,
  PANTRY_ITEM_UNITS,
  STOCK_STATUSES,
} from "@/lib/pantry-item";
import {
  listPantryItems,
  type PantryItemWithLocations,
} from "@/lib/pantry-items";
import { runTool } from "./run-tool";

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

// One server per request (the endpoint is stateless), bound to the one
// household its token belongs to.
export function createMcpServer(householdId: string): McpServer {
  const server = new McpServer({ name: "hyllan", version: "1.0.0" });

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
      runTool(
        {
          tool: "list_pantry_items",
          householdId,
          outputSchema: pantryItemListSchema,
        },
        async () => {
          const items = await listPantryItems(db, householdId);
          return { items: items.map(toToolItem) };
        },
      ),
  );

  return server;
}
