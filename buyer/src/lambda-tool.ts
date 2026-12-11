import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { KMSClient } from "@aws-sdk/client-kms";
import { DynamoDBDocumentClient, PutCommand } from "@aws-sdk/lib-dynamodb";
import { randomUUID } from "node:crypto";
import { comprar, ehOferta, type Compra } from "./comprador.js";
import { atomicoParaUsdc } from "./orcamento.js";
import { OrcamentoDynamo } from "./orcamento-dynamo.js";
import { criarAssinadorKms } from "./signer-kms.js";

/**
 * Lambda do BUYER: a unica coisa que pode acionar kms:Sign (role de pagamento).
 * So e invocada pela role do agente (IAM), nunca pela internet.
 *
 * Evento: { tarefa_id, acao: "catalogo" | "comprar", oferta_id?, corpo? }
 *  - tarefa_id vem do invocation_state do agente (fora do alcance do modelo);
 *  - o teto esta na tabela Tarefas, gravado pela API quando a tarefa nasceu.
 */
const db = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
const kms = new KMSClient({});

const env = (n: string) => {
  const v = process.env[n];
  if (!v) throw new Error(`Variavel ${n} ausente`);
  return v;
};

let assinador: Awaited<ReturnType<typeof criarAssinadorKms>> | undefined;

interface Evento {
  tarefa_id?: unknown;
  acao?: unknown;
  oferta_id?: unknown;
  corpo?: unknown;
}

const log = (o: Record<string, unknown>) => console.log(JSON.stringify(o));

export async function handler(ev: Evento) {
  if (typeof ev.tarefa_id !== "string" || !ev.tarefa_id) return { erro: "SEM_TAREFA" };
  const orcamento = new OrcamentoDynamo(db, env("TABELA_TAREFAS"), ev.tarefa_id);
  const estado = await orcamento.ler();
  if (!estado) return { erro: "TAREFA_INEXISTENTE" };
  const saldo = {
    teto_usdc: atomicoParaUsdc(estado.teto),
    gasto_usdc: atomicoParaUsdc(estado.gasto),
    disponivel_usdc: atomicoParaUsdc(estado.disponivel),
  };
  const sellerUrl = env("SELLER_URL").replace(/\/+$/, "");

  if (ev.acao === "catalogo") {
    const [ofertas, vitrine] = await Promise.all(
      ["/ofertas", "/vitrine"].map(async (r) => (await fetch(sellerUrl + r)).json()),
    );
    return { gratis: true, orcamento: saldo, ofertas_pagas: ofertas, vitrine };
  }

  if (ev.acao !== "comprar") return { erro: "ACAO_INVALIDA" };
  if (!ehOferta(ev.oferta_id)) return { erro: "OFERTA_INVALIDA", validas: ["cupons-publicos", "cupom-aplicavel", "frete"] };
  const corpo = ev.corpo && typeof ev.corpo === "object" ? (ev.corpo as Record<string, unknown>) : undefined;

  assinador ??= await criarAssinadorKms(kms, env("KMS_KEY_ID"));
  let compra: Compra;
  try {
    compra = await comprar(ev.oferta_id, corpo, {
      sellerUrl,
      assinar: assinador.assinar,
      endereco: assinador.address,
      orcamento,
      payTo: env("SELLER_PAY_TO"),
    });
  } catch (e) {
    log({ tipo: "falha_compra", tarefa_id: ev.tarefa_id, oferta: ev.oferta_id, erro: String(e) });
    compra = { oferta: ev.oferta_id, status: "FALHOU", valorUsdc: null, motivo: "ERRO_INTERNO" };
  }

  // Registro de auditoria (sem dados sensiveis: nada de assinatura nem chave).
  const registro = {
    tarefa_id: ev.tarefa_id,
    sk: `${new Date().toISOString()}#${randomUUID().slice(0, 8)}`,
    user_id: estado.userId,
    oferta: compra.oferta,
    status: compra.status,
    valor_usdc: compra.valorUsdc,
    motivo: compra.motivo,
    transacao: compra.transacao,
    pagador: compra.pagador,
    http_status: compra.httpStatus,
    rede: "eip155:84532",
  };
  await db.send(new PutCommand({ TableName: env("TABELA_COMPRAS"), Item: registro }));
  log({ tipo: "compra", ...registro });

  const depois = await orcamento.ler();
  return {
    ...compra,
    orcamento: depois && {
      teto_usdc: atomicoParaUsdc(depois.teto),
      gasto_usdc: atomicoParaUsdc(depois.gasto),
      disponivel_usdc: atomicoParaUsdc(depois.disponivel),
    },
  };
}
