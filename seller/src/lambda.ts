import serverless from "serverless-http";
import { criarApp } from "./app.js";

export const handler = serverless(
  criarApp({
    payTo: process.env.SELLER_PAY_TO!,
    facilitatorUrl: process.env.FACILITATOR_URL ?? "https://x402.org/facilitator",
  }),
);
