export interface Product {
  sku: string;
  name: string;
  price: number; // cents
  stock: number;
}

export interface OrderLine {
  sku: string;
  name: string;
  price: number; // cents
  qty: number;
}

export type OrderStatus = "pending" | "paid" | "payment_failed" | "partially_refunded" | "refunded";

export interface Order {
  id: string;
  email: string;
  items: OrderLine[];
  total: number; // cents
  refunded: number; // cents
  status: OrderStatus;
  createdAt: number; // epoch ms
}

export const products: Record<string, Product> = {
  "MUG-01": { sku: "MUG-01", name: "Sedena mug", price: 1200, stock: 5000 },
  "TEE-02": { sku: "TEE-02", name: "Night shift tee", price: 2400, stock: 5000 },
  "CAP-03": { sku: "CAP-03", name: "Owl cap", price: 1800, stock: 5000 },
  "STK-04": { sku: "STK-04", name: "Sticker pack", price: 500, stock: 5000 },
  "NBK-05": { sku: "NBK-05", name: "Notebook", price: 900, stock: 5000 }
};

export const orders: Record<string, Order> = {};

export function restock(line: OrderLine): void {
  products[line.sku].stock += line.qty;
}
