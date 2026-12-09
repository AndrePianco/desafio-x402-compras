import serverless from "serverless-http";
import { criarApp } from "./app.js";

const app = criarApp({
  payTo: process.env.SELLER_PAY_TO!,
  facilitatorUrl: process.env.FACILITATOR_URL ?? "https://x402.org/facilitator",
});

// Sincroniza com o facilitador na fase INIT (top-level await): a Lambda so
// recebe requisicoes depois disso, e nada fica pendente quando ela congela.
// Se falhar, a primeira requisicao paga tenta de novo (com await).
await app.preparar().catch((e) => console.error(JSON.stringify({ tipo: "init_facilitador_falhou", erro: String(e) })));

export const handler = serverless(app);
