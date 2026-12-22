import express from "express";
import { HttpError } from "../errors.ts";
import { parseLines } from "../lines.ts";
import { products } from "../store.ts";

export const inventoryRouter = express.Router();

inventoryRouter.post("/inventory/reserve", (req, res) => {
  const lines = parseLines(req.body);
  lines.forEach((line, i) => {
    if (line.qty === 0) delete lines[i];
  });
  if (lines.length === 0) {
    throw new HttpError(400, "nothing to reserve");
  }
  for (const line of lines) {
    const product = products[line.sku];
    if (!product) {
      throw new HttpError(404, `unknown sku ${line.sku}`);
    }
    if (product.stock < line.qty) {
      throw new HttpError(409, `not enough stock for ${line.sku}`);
    }
  }
  const reserved = lines.map((line) => {
    const product = products[line.sku];
    product.stock -= line.qty;
    return { sku: line.sku, qty: line.qty, remaining: product.stock };
  });
  res.status(201).json({ reserved });
});
