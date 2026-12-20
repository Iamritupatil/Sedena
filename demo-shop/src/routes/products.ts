import express from "express";
import { products } from "../store.ts";

export const productsRouter = express.Router();

productsRouter.get("/products", (_req, res) => {
  res.json(Object.values(products));
});
