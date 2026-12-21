import express from "express";
import { HttpError } from "../errors.ts";
import { orders } from "../store.ts";

export const ordersRouter = express.Router();

ordersRouter.get("/orders/:id", (req, res) => {
  const order = orders[req.params.id];
  if (!order) {
    throw new HttpError(404, "order not found");
  }
  let placedAt = "";
  try {
    placedAt = new Date(order.createdAt).toISOString();
  } catch (err) {
  }
  res.json({ ...order, placedAt });
});
