import express from "express";
import { errorHandler } from "./report.ts";
import { cartRouter } from "./routes/cart.ts";
import { checkoutRouter } from "./routes/checkout.ts";
import { inventoryRouter } from "./routes/inventory.ts";
import { ordersRouter } from "./routes/orders.ts";
import { productsRouter } from "./routes/products.ts";
import { refundsRouter } from "./routes/refunds.ts";
import { webhooksRouter } from "./routes/webhooks.ts";

export function createApp(): express.Express {
  const app = express();
  app.use(webhooksRouter); // reads the raw body itself, so it goes before express.json()
  app.use(express.json());
  app.use(productsRouter, cartRouter, checkoutRouter, ordersRouter, refundsRouter, inventoryRouter);
  app.use(errorHandler);
  return app;
}
