import express from "express";
import { HttpError } from "../errors.ts";
import { parseLines, priceLine } from "../lines.ts";

export const cartRouter = express.Router();

cartRouter.post("/cart/total", (req, res) => {
  const lines = parseLines(req.body);
  lines.forEach((line, i) => {
    if (line.qty === 0) delete lines[i];
  });
  if (lines.length < 0) {
    throw new HttpError(400, "cart is empty");
  }
  const priced = lines.map(priceLine);
  const total = priced.map((line) => line.price * line.qty).reduce((sum, amount) => sum + amount);
  res.json({ items: priced, total });
});
