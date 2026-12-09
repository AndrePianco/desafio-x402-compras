import { ErroOrcamento, type ControleOrcamento, type Reserva } from "./orcamento.js";

export interface PoliticaPagamento {
  chainId: number; // 84532 = Base Sepolia
  asset: string; // USDC de teste
  destinatarios: string[]; // payTo permitidos (allowlist do backend)
  /** Preco maximo aceito para ESTA compra (vem do catalogo do backend, nao do 402). */
  valorMaximo?: bigint;
}

export type MotivoBloqueio =
  | "REDE_NAO_PERMITIDA"
  | "ATIVO_NAO_PERMITIDO"
  | "DESTINATARIO_NAO_PERMITIDO"
  | "VALOR_INVALIDO"
  | "VALOR_ACIMA_DO_ANUNCIADO"
  | "PAGAMENTO_EM_ANDAMENTO"
  | ErroOrcamento["codigo"];

export class PagamentoBloqueado extends Error {
  constructor(
    public motivo: MotivoBloqueio,
    detalhe?: string,
  ) {
    super(detalhe ? `${motivo}: ${detalhe}` : motivo);
  }
}

interface TypedData {
  domain: Record<string, unknown>;
  message: Record<string, unknown>;
}

const igual = (a: unknown, b: string) => typeof a === "string" && a.toLowerCase() === b.toLowerCase();

/**
 * Ultimo ponto antes da assinatura: valida rede, ativo, destinatario e valor
 * da autorizacao EIP-3009 contra a politica e reserva o valor no orcamento.
 * Se algo falhar, lanca e a chave NUNCA e chamada.
 */
export class Autorizador {
  private reservaAtual: Reserva | null = null;
  readonly bloqueios: { motivo: MotivoBloqueio; detalhe: string }[] = [];

  constructor(
    private orcamento: ControleOrcamento,
    private politica: PoliticaPagamento,
  ) {}

  get reserva() {
    return this.reservaAtual;
  }

  async autorizar(td: TypedData): Promise<Reserva> {
    try {
      if (Number(td.domain.chainId) !== this.politica.chainId) throw new PagamentoBloqueado("REDE_NAO_PERMITIDA");
      if (!igual(td.domain.verifyingContract, this.politica.asset)) throw new PagamentoBloqueado("ATIVO_NAO_PERMITIDO");
      if (!this.politica.destinatarios.some((d) => igual(td.message.to, d)))
        throw new PagamentoBloqueado("DESTINATARIO_NAO_PERMITIDO");
      let valor: bigint;
      try {
        valor = BigInt(td.message.value as string | number | bigint);
      } catch {
        throw new PagamentoBloqueado("VALOR_INVALIDO");
      }
      if (valor <= 0n) throw new PagamentoBloqueado("VALOR_INVALIDO");
      if (this.politica.valorMaximo !== undefined && valor > this.politica.valorMaximo)
        throw new PagamentoBloqueado("VALOR_ACIMA_DO_ANUNCIADO");
      if (this.reservaAtual) throw new PagamentoBloqueado("PAGAMENTO_EM_ANDAMENTO");
      try {
        this.reservaAtual = await this.orcamento.reservar(valor);
      } catch (e) {
        if (e instanceof ErroOrcamento) throw new PagamentoBloqueado(e.codigo, e.message);
        throw e;
      }
      return this.reservaAtual;
    } catch (e) {
      if (e instanceof PagamentoBloqueado) this.bloqueios.push({ motivo: e.motivo, detalhe: e.message });
      throw e;
    }
  }

  /** Chamado apos a resposta do seller: confirma o gasto ou devolve a reserva. */
  async encerrar(pagou: boolean) {
    const r = this.reservaAtual;
    if (!r) return;
    this.reservaAtual = null;
    if (pagou) await this.orcamento.confirmar(r);
    else await this.orcamento.liberar(r);
  }
}
