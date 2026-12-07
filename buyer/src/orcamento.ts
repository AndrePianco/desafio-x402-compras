/**
 * Orcamento por tarefa. Valores em unidades atomicas de USDC (6 casas), bigint.
 * saldo = teto - gasto confirmado - reservas pendentes.
 * O teto vem SO do backend (config da tarefa); nada do chat ou do modelo chega aqui.
 */
export class ErroOrcamento extends Error {
  constructor(public codigo: "TETO_ZERO" | "SALDO_INSUFICIENTE" | "RESERVA_INVALIDA", msg: string) {
    super(msg);
  }
}

export interface Reserva { id: number; valor: bigint; }

export function usdcParaAtomico(usdc: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(usdc.trim());
  if (!m) throw new Error(`Valor USDC invalido: ${usdc}`);
  return BigInt(m[1]) * 1_000_000n + BigInt((m[2] ?? "").padEnd(6, "0"));
}

export function atomicoParaUsdc(v: bigint): string {
  return `${v / 1_000_000n}.${(v % 1_000_000n).toString().padStart(6, "0")}`;
}

export class Orcamento {
  private confirmado = 0n;
  private pendentes = new Map<number, bigint>();
  private seq = 0;

  constructor(readonly teto: bigint) {
    if (teto < 0n) throw new Error("Teto negativo");
  }

  get gastoConfirmado() { return this.confirmado; }
  get saldoDisponivel() {
    let reservado = 0n;
    for (const v of this.pendentes.values()) reservado += v;
    return this.teto - this.confirmado - reservado;
  }

  reservar(valor: bigint): Reserva {
    if (valor <= 0n) throw new ErroOrcamento("RESERVA_INVALIDA", "Valor da reserva deve ser positivo");
    if (this.teto === 0n) throw new ErroOrcamento("TETO_ZERO", "Compras desativadas (teto 0)");
    if (valor > this.saldoDisponivel) {
      throw new ErroOrcamento(
        "SALDO_INSUFICIENTE",
        `Saldo ${atomicoParaUsdc(this.saldoDisponivel)} USDC menor que o preco ${atomicoParaUsdc(valor)}`,
      );
    }
    const id = ++this.seq;
    this.pendentes.set(id, valor);
    return { id, valor };
  }

  confirmar(r: Reserva) {
    if (!this.pendentes.delete(r.id)) throw new ErroOrcamento("RESERVA_INVALIDA", "Reserva inexistente");
    this.confirmado += r.valor;
  }

  liberar(r: Reserva) {
    this.pendentes.delete(r.id);
  }
}
