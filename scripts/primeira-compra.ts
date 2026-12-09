/**
 * Cliente x402 simples, SEM o agente: prova o 402 e a compra na Base Sepolia
 * usando a carteira KMS (pela Lambda de pagamento, a unica que pode assinar).
 *
 *   npm run primeira-compra -- --teto 0.05 --oferta cupons-publicos
 *   npm run primeira-compra -- --teto 0.03 --sequencia cupons-publicos,frete,frete
 *
 * O teto e passado por CLI e gravado na tarefa ANTES da execucao (fora de qualquer chat).
 * Requer credenciais AWS de operador (dynamodb:PutItem na tabela Tarefas e
 * lambda:InvokeFunction na Lambda do buyer).
 */
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { DynamoDBDocumentClient, PutCommand } from "@aws-sdk/lib-dynamodb";
import { randomUUID } from "node:crypto";
import { usdcParaAtomico } from "../buyer/src/orcamento.js";
import { arg, saidas } from "./saidas.js";

const CORPOS: Record<string, unknown> = {
  "cupons-publicos": undefined,
  "cupom-aplicavel": { loja: "B", carrinho: [{ sku: "fone-bt-x1", qtd: 1 }], perfil: { primeiraCompra: true } },
  frete: { cep: "01310100", finalistas: [{ loja: "A", subtotal: 200 }, { loja: "B", subtotal: 180 }] },
};

const s = saidas();
const teto = Number(usdcParaAtomico(arg("teto", "0.05")!));
const sequencia = (arg("sequencia") ?? arg("oferta", "cupons-publicos")!).split(",");

// 1) Mostra o 402 cru da primeira rota.
const rota = { "cupons-publicos": "agregador/cupons", "cupom-aplicavel": "loja/cupons/aplicaveis", frete: "entregas/cotacoes" }[
  sequencia[0]
];
const r402 = await fetch(`${s.SellerUrl}${rota}`, {
  method: sequencia[0] === "cupons-publicos" ? "GET" : "POST",
  headers: { "Content-Type": "application/json" },
  body: sequencia[0] === "cupons-publicos" ? undefined : JSON.stringify(CORPOS[sequencia[0]]),
});
const exigencias = JSON.parse(Buffer.from(r402.headers.get("payment-required") ?? "", "base64").toString() || "{}");
console.log(`HTTP ${r402.status} em /${rota}`);
console.log(JSON.stringify(exigencias.accepts ?? exigencias, null, 2));

// 2) Cria uma tarefa de CLI com o teto informado.
const db = DynamoDBDocumentClient.from(new DynamoDBClient({ region: "us-east-1" }));
const tarefaId = `cli_${randomUUID()}`;
await db.send(
  new PutCommand({
    TableName: s.TabelaTarefas,
    Item: {
      tarefa_id: tarefaId,
      user_id: "cli",
      pedido: `primeira-compra ${sequencia.join(",")}`,
      status: "EM_EXECUCAO",
      criada_em: new Date().toISOString(),
      teto,
      gasto: 0,
      reservado: 0,
      disponivel: teto,
    },
  }),
);
console.log(`\nTarefa ${tarefaId} com teto ${arg("teto", "0.05")} USDC`);

// 3) Compra pela Lambda de pagamento (autorizador + KMS).
const lambda = new LambdaClient({ region: "us-east-1" });
for (const oferta of sequencia) {
  const out = await lambda.send(
    new InvokeCommand({
      FunctionName: s.BuyerFunction,
      Payload: Buffer.from(JSON.stringify({ tarefa_id: tarefaId, acao: "comprar", oferta_id: oferta, corpo: CORPOS[oferta] })),
    }),
  );
  const res = JSON.parse(Buffer.from(out.Payload ?? []).toString() || "{}");
  console.log(`\n== ${oferta}: ${res.status} ${res.valorUsdc ?? ""} ${res.motivo ?? ""}`);
  if (res.transacao) console.log(`   tx: https://sepolia.basescan.org/tx/${res.transacao}`);
  if (res.dados) console.log(`   dado entregue: ${JSON.stringify(res.dados)}`);
  console.log(`   orcamento: ${JSON.stringify(res.orcamento)}`);
}
