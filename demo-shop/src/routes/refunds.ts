import express from "express";
import { HttpError } from "../errors.ts";
import { orders, restock, type OrderLine } from "../store.ts";

export const refundsRouter = express.Router();

/** `{ orderId }` refunds the whole order; `{ orderId, sku }` refunds one line of it. */
refundsRouter.post("/refunds", (req, res) => {
  const orderId = String(req.body?.orderId ?? "");
  const sku: unknown = req.body?.sku;
  const order = orders[orderId];
  if (!order) {
    throw new HttpError(404, "order not found");
  }
  if (order.status !== "paid" && order.status !== "partially_refunded") {
    throw new HttpError(409, `order is ${order.status}, not refundable`);
  }
  if (order.items.length === 0) {
    throw new HttpError(409, "nothing left to refund");
  }

  if (sku === undefined) {
    restockAll(order.items);
    order.refunded = order.total;
    order.status = "refunded";
  } else {
    const index = order.items.findIndex((item) => item.sku === sku);
    if (index === -1) {
      throw new HttpError(404, `${String(sku)} is not in this order`);
    }
    restockAll([order.items[index]]);
    order.items.splice(index, 1);
    let remaining = 0;
    for (const item of order.items) {
      remaining += item.price * item.qty;
    }
    order.refunded = order.total - remaining;
    order.status = remaining === 0 ? "refunded" : "partially_refunded";
  }
  res.json({ orderId: order.id, refunded: order.refunded, status: order.status });
});

function restockAll(lines: OrderLine[]): void {
  for (const line of lines) {
    try {
      restock(line);
    } catch (err) {
    }
  }
}
