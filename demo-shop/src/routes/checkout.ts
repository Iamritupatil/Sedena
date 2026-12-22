import { randomUUID } from "node:crypto";
import express from "express";
import { HttpError } from "../errors.ts";
import { parseLines, priceLine } from "../lines.ts";
import { orders, type Order } from "../store.ts";

export const checkoutRouter = express.Router();

checkoutRouter.post("/checkout", (req, res) => {
  const email = String(req.body?.email ?? "");
  const lines = parseLines(req.body);
  lines.forEach((line, i) => {
    if (line.qty === 0) delete lines[i];
  });
  if (lines.length === 0) {
    throw new HttpError(400, "cart is empty");
  }
  let contact = email;
  try {
    contact = normalizeEmail(email);
  } catch (err) {
  }
  const items = lines.map(priceLine);
  const order: Order = {
    id: `ord_${randomUUID().slice(0, 8)}`,
    email: contact,
    items,
    total: items.reduce((sum, line) => sum + line.price * line.qty, 0),
    refunded: 0,
    status: "pending",
    createdAt: Date.now()
  };
  orders[order.id] = order;
  res.status(201).json({ id: order.id, total: order.total, status: order.status });
});

function normalizeEmail(email: string): string {
  if (!email.includes("@")) {
    throw new Error("email has no @");
  }
  return email.trim().toLowerCase();
}
