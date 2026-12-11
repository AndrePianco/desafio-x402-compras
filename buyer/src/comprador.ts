import { x402Client, x402HTTPClient } from "@x402/core/client";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import type { ClientEvmSigner } from "@x402/evm";
import { Autorizador, PagamentoBloqueado, type PoliticaPagamento } from "./autorizador.js";
import { atomicoParaUsdc, type ControleOrcamento } from "./orcamento.js";

export const REDE = "eip155:84532" as const; // Base Sepolia
export const CHAIN_ID = 84532;
export const USDC_BASE_SEPOLIA = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";

/**
 * Allowlist do BACKEND: o modelo escolhe so o id da oferta e o corpo.
 * Metodo, rota e preco maximo sao fixos aqui. O agente nunca informa URL,
 * destinatario nem valor.
 */
export const OFERTAS = {
  "cupons-publicos": { metodo: "GET", rota: "/agregador/cupons", precoMaximo: 10_000n },
  "cupom-aplicavel": { metodo: "POST", rota: "/loja/cupons/aplicaveis", precoMaximo: 30_000n },
  frete: { metodo: "POST", rota: "/entregas/cotacoes", precoMaximo: 20_000n },
} as const;
export type OfertaId = keyof typeof OFERTAS;
export const ehOferta = (id: unknown): id is OfertaId => typeof id === "string" && id in OFERTAS;

export interface Compra {
  oferta: OfertaId;
  status: "PAGA" | "BLOQUEADA" | "FALHOU";
  valorUsdc: string | null;
  motivo?: string;
  transacao?: string;
  pagador?: string;
  httpStatus?: number;
  dados?: unknown;
}

export interface DepsComprador {
  sellerUrl: string;
  /** Signer cru (KMS em producao). O Comprador o envolve com o Autorizador. */
  assinar: (td: Parameters<ClientEvmSigner["signTypedData"]>[0]) => Promise<`0x${string}`>;
  endereco: `0x${string}`;
  orcamento: ControleOrcamento;
  payTo: string;
  fetch?: typeof globalThis.fetch;
}

/**
 * Executa UMA compra x402 v2 de forma explicita (sem retry automatico):
 *   1. chama a rota e espera o 402 com as exigencias de pagamento;
 *   2. o Autorizador valida rede/ativo/destinatario/valor e reserva no orcamento;
 *   3. so entao o signer assina (EIP-3009) e a requisicao e repetida;
 *   4. com 2xx + PAYMENT-RESPONSE de sucesso, o gasto e confirmado; senao a reserva volta.
 */
export async function comprar(
  oferta: OfertaId,
  corpo: Record<string, unknown> | undefined,
  deps: DepsComprador,
): Promise<Compra> {
  const cfg = OFERTAS[oferta];
  const f = deps.fetch ?? globalThis.fetch;
  const politica: PoliticaPagamento = {
    chainId: CHAIN_ID,
    asset: USDC_BASE_SEPOLIA,
    destinatarios: [deps.payTo],
    valorMaximo: cfg.precoMaximo,
  };
  const autorizador = new Autorizador(deps.orcamento, politica);
  const signer: ClientEvmSigner = {
    address: deps.endereco,
    async signTypedData(td) {
      await autorizador.autorizar(td); // bloqueia ANTES de qualquer assinatura
      return deps.assinar(td);
    },
  };
  const http = new x402HTTPClient(new x402Client().register(REDE, new ExactEvmScheme(signer)));

  let url = deps.sellerUrl.replace(/\/+$/, "") + cfg.rota;
  if (cfg.metodo === "GET" && corpo) {
    const q = new URLSearchParams(
      Object.entries(corpo).flatMap(([k, v]) => (v === undefined || v === null ? [] : [[k, String(v)]])),
    );
    if ([...q].length) url += `?${q}`;
  }
  const init = (extra: Record<string, string> = {}): RequestInit => ({
    method: cfg.metodo,
    headers: { "Content-Type": "application/json", ...extra },
    body: cfg.metodo === "POST" ? JSON.stringify(corpo ?? {}) : undefined,
  });

  // 5xx antes de qualquer assinatura (ex.: cold start do seller) pode ser repetido sem risco.
  let primeira = await f(url, init());
  if (primeira.status >= 500) {
    await primeira.body?.cancel();
    primeira = await f(url, init());
  }
  if (primeira.status !== 402) {
    return { oferta, status: "FALHOU", valorUsdc: null, httpStatus: primeira.status, motivo: "SELLER_NAO_PEDIU_PAGAMENTO" };
  }
  const textoPrimeira = await primeira.text();
  let corpo402: unknown;
  try {
    corpo402 = textoPrimeira ? JSON.parse(textoPrimeira) : undefined;
  } catch {
    corpo402 = undefined;
  }
  const exigencias = http.getPaymentRequiredResponse((n) => primeira.headers.get(n), corpo402);

  let payload;
  try {
    payload = await http.createPaymentPayload(exigencias);
  } catch (e) {
    const b = autorizador.bloqueios.at(-1);
    if (b || e instanceof PagamentoBloqueado) {
      return {
        oferta,
        status: "BLOQUEADA",
        valorUsdc: atomicoParaUsdc(BigInt(String(exigencias.accepts[0]?.amount ?? 0))),
        motivo: b?.motivo ?? (e as PagamentoBloqueado).motivo,
      };
    }
    await autorizador.encerrar(false);
    throw e;
  }

  // Depois de assinar, o desfecho so e "falhou" quando o seller responde sem
  // liquidar. Erro de rede = incerto: a autorizacao assinada pode ter sido
  // liquidada, entao o valor continua contando contra o teto.
  let desfecho: "pago" | "falhou" | "incerto" = "incerto";
  try {
    const segunda = await f(url, init(http.encodePaymentSignatureHeader(payload)));
    let liquidacao: { success: boolean; transaction?: string; payer?: string; errorReason?: string } | null = null;
    try {
      liquidacao = http.getPaymentSettleResponse((n) => segunda.headers.get(n));
    } catch {
      liquidacao = null;
    }
    const pagou = segunda.ok && !!liquidacao?.success;
    desfecho = pagou ? "pago" : "falhou";
    const valor = autorizador.reserva?.valor ?? 0n;
    const dados = segunda.headers.get("content-type")?.includes("json") ? await segunda.json() : await segunda.text();
    return {
      oferta,
      status: pagou ? "PAGA" : "FALHOU",
      valorUsdc: atomicoParaUsdc(valor),
      httpStatus: segunda.status,
      transacao: liquidacao?.transaction,
      pagador: liquidacao?.payer,
      motivo: pagou ? undefined : (liquidacao?.errorReason ?? "PAGAMENTO_NAO_LIQUIDADO"),
      dados: pagou ? dados : undefined,
    };
  } finally {
    await autorizador.encerrar(desfecho !== "falhou");
  }
}
