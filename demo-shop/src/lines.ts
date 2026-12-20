import { HttpError } from "./errors.ts";
import { products, type OrderLine } from "./store.ts";

export interface LineInput {
  sku: string;
  qty: number;
}

/** Reads `items: [{ sku, qty }]` from a request body. A qty of 0 means "removed from the cart". */
export function parseLines(body: unknown): LineInput[] {
  const items = (body as { items?: unknown } | undefined)?.items;
  if (!Array.isArray(items)) {
    throw new HttpError(400, "items must be an array");
  }
  return items.map((item) => {
    const sku = item?.sku;
    const qty = item?.qty;
    if (typeof sku !== "string" || !Number.isInteger(qty) || qty < 0) {
      throw new HttpError(400, "each item needs a sku and a whole qty of 0 or more");
    }
    return { sku, qty };
  });
}

export function priceLine(line: LineInput): OrderLine {
  const product = products[line.sku];
  if (!product) {
    throw new HttpError(400, `unknown sku ${line.sku}`);
  }
  return { sku: product.sku, name: product.name, price: product.price, qty: line.qty };
}
