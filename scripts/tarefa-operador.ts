/**
 * Executa uma tarefa do agente SEM passar pelo Cognito, com credenciais AWS de
 * OPERADOR: cria a tarefa (teto por CLI) na tabela e invoca o runtime do
 * agente no AgentCore -- o mesmo caminho que POST /tarefas faz apos o login.
 * Util para reproduzir cenarios. Para o fluxo do usuario, use scripts/tarefa.ts.
 *
 *   npm run tarefa:operador -- --teto 0.05 "Quero o fone ... com retirada ..."
 */
import { BedrockAgentCoreClient, InvokeAgentRuntimeCommand } from "@aws-sdk/client-bedrock-agentcore";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { randomUUID } from "node:crypto";
import type { Readable } from "node:stream";
import { tetoDeTexto, TETO_MAXIMO } from "../api/src/comum.js";
import { atomicoParaUsdc } from "../buyer/src/orcamento.js";
import { arg, saidas } from "./saidas.js";

const s = saidas();
const pedido = process.argv.slice(2).filter((a, i, v) => !a.startsWith("--") && v[i - 1] !== "--teto").at(-1);
if (!pedido) throw new Error('Informe o pedido: npm run tarefa:operador -- --teto 0.05 "..."');
// Mesma regra de PUT /config: decimal com ate 6 casas e no maximo TETO_MAXIMO.
const tetoOuNulo = tetoDeTexto(arg("teto", "0.05"));
if (tetoOuNulo === null) {
  throw new Error(`--teto invalido: use um valor entre 0 e ${atomicoParaUsdc(BigInt(TETO_MAXIMO))} USDC (ex.: 0.05)`);
}
const teto = tetoOuNulo;

const db = DynamoDBDocumentClient.from(new DynamoDBClient({ region: "us-east-1" }));
const tarefaId = `op_${randomUUID()}`;
await db.send(
  new PutCommand({
    TableName: s.TabelaTarefas,
    Item: {
      tarefa_id: tarefaId,
      user_id: "operador",
      pedido,
      status: "EM_EXECUCAO",
      criada_em: new Date().toISOString(),
      teto,
      gasto: 0,
      reservado: 0,
      disponivel: teto,
    },
  }),
);
console.log(`tarefa ${tarefaId} | teto ${atomicoParaUsdc(BigInt(teto))} USDC\npedido: ${pedido}\n`);

const ac = new BedrockAgentCoreClient({ region: "us-east-1" });
const r = await ac.send(
  new InvokeAgentRuntimeCommand({
    agentRuntimeArn: s.AgenteRuntimeArn,
    runtimeSessionId: `sessao-${tarefaId}`,
    contentType: "application/json",
    accept: "text/event-stream",
    payload: Buffer.from(JSON.stringify({ tarefa_id: tarefaId, pedido })),
  }),
);
let pendente = "";
let resposta = "";
for await (const pedaco of r.response as Readable) {
  pendente += Buffer.from(pedaco).toString("utf8");
  let i: number;
  while ((i = pendente.indexOf("\n")) >= 0) {
    const linha = pendente.slice(0, i).trim();
    pendente = pendente.slice(i + 1);
    if (!linha.startsWith("data:")) continue;
    const ev = JSON.parse(linha.slice(5));
    if (ev.tipo === "tool_chamada") console.log(`-> ${ev.nome} ${JSON.stringify(ev.argumentos)}`);
    else if (ev.tipo === "tool_resultado") {
      const o = ev.resultado ?? {};
      console.log(`<- ${o.status ?? (o.gratis ? "GRATIS" : "ok")} ${o.valorUsdc ?? ""} ${o.motivo ?? ""} ${o.transacao ?? ""}`);
    } else if (ev.tipo === "fim") resposta = ev.resposta;
    else if (ev.tipo === "erro") console.log(`ERRO: ${ev.mensagem}`);
  }
}
const t = (await db.send(new GetCommand({ TableName: s.TabelaTarefas, Key: { tarefa_id: tarefaId } }))).Item!;
await db.send(
  new PutCommand({ TableName: s.TabelaTarefas, Item: { ...t, status: "CONCLUIDA", resposta, concluida_em: new Date().toISOString() } }),
);
const compras = await db.send(
  new QueryCommand({
    TableName: s.TabelaCompras,
    KeyConditionExpression: "tarefa_id = :t",
    ExpressionAttributeValues: { ":t": tarefaId },
  }),
);
console.log(`\n${resposta}\n\n== gasto ${atomicoParaUsdc(BigInt(t.gasto))} de ${atomicoParaUsdc(BigInt(t.teto))} USDC`);
for (const c of compras.Items ?? []) console.log(`   ${c.oferta} ${c.status} ${c.valor_usdc ?? ""} ${c.motivo ?? c.transacao ?? ""}`);
