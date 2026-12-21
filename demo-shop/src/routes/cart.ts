import express from "express";
import { HttpError } from "../errors.ts";
import { parseLines, priceLine } from "../lines.ts";

export const cartRouter = express.Router();

cartRouter.post("/cart/total", (req, res) => {
  const lines = parseLines(req.body).filter((line) => line.qty !== 0);
  if (lines.length === 0) {
    throw new HttpError(400, "cart is empty");
  }
  const priced = lines.map(priceLine);
  const total = priced.map((line) => line.price * line.qty).reduce((sum, amount) => sum + amount, 0);
  res.json({ items: priced, total });
});
