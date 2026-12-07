import { criarApp } from "./app.js";

const payTo = process.env.SELLER_PAY_TO;
if (!payTo) throw new Error("Defina SELLER_PAY_TO (endereco PUBLICO do seller)");
const porta = Number(process.env.PORT ?? 4021);
criarApp({ payTo, facilitatorUrl: process.env.FACILITATOR_URL ?? "https://x402.org/facilitator" }).listen(porta, () =>
  console.log(`seller em http://localhost:${porta}`),
);
