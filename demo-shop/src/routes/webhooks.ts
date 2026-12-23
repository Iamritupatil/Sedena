import express from "express";
import { HttpError } from "../errors.ts";
import { orders } from "../store.ts";

export const webhooksRouter = express.Router();

/** The payment provider posts `{ type: "payment.succeeded" | "payment.failed", data: { orderId } }`. */
webhooksRouter.post("/webhooks/payment", express.text({ type: "*/*" }), (req, res) => {
  let event;
  try {
    event = JSON.parse(req.body);
  } catch {
    throw new HttpError(400, "invalid JSON");
  }
  const order = orders[String(event.data.orderId)];
  if (!order) {
    throw new HttpError(404, "order not found");
  }
  if (event.type === "payment.succeeded") {
    order.status = "paid";
  } else if (event.type === "payment.failed") {
    order.status = "payment_failed";
  }
  res.json({ received: true });
});
