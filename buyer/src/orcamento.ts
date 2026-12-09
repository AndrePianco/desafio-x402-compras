/**
 * Orcamento por tarefa. Valores em unidades atomicas de USDC (6 casas), bigint.
 * saldo = teto - gasto confirmado - reservas pendentes.
 * O teto vem SO do backend (config da tarefa); nada do chat ou do modelo chega aqui.
 */
export type CodigoOrcamento = "TETO_ZERO" | "SALDO_INSUFICIENTE" | "RESERVA_INVALIDA";

export class ErroOrcamento extends Error {
  constructor(
    public codigo: CodigoOrcamento,
    msg: string,
  ) {
    super(msg);
  }
}

export interface Reserva {
  id: string;
  valor: bigint;
}

/**
 * Contrato que o Autorizador usa. Ha duas implementacoes:
 * - `Orcamento` (memoria): CLI local e testes;
 * - `OrcamentoDynamo` (orcamento-dynamo.ts): Lambda, com update condicional atomico.
 */
export interface ControleOrcamento {
  reservar(valor: bigint): Reserva | Promise<Reserva>;
  confirmar(r: Reserva): void | Promise<void>;
  liberar(r: Reserva): void | Promise<void>;
}

export function usdcParaAtomico(usdc: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(usdc.trim());
  if (!m) throw new Error(`Valor USDC invalido: ${usdc}`);
  return BigInt(m[1]) * 1_000_000n + BigInt((m[2] ?? "").padEnd(6, "0"));
}

export function atomicoParaUsdc(v: bigint): string {
  const sinal = v < 0n ? "-" : "";
  const a = v < 0n ? -v : v;
  return `${sinal}${a / 1_000_000n}.${(a % 1_000_000n).toString().padStart(6, "0")}`;
}

export function erroSaldo(saldo: bigint, valor: bigint) {
  return new ErroOrcamento(
    "SALDO_INSUFICIENTE",
    `Saldo ${atomicoParaUsdc(saldo)} USDC menor que o preco ${atomicoParaUsdc(valor)}`,
  );
}

export class Orcamento implements ControleOrcamento {
  private confirmado = 0n;
  private pendentes = new Map<string, bigint>();
  private seq = 0;

  constructor(readonly teto: bigint) {
    if (teto < 0n) throw new Error("Teto negativo");
  }

  get gastoConfirmado() {
    return this.confirmado;
  }
  get saldoDisponivel() {
    let reservado = 0n;
    for (const v of this.pendentes.values()) reservado += v;
    return this.teto - this.confirmado - reservado;
  }

  reservar(valor: bigint): Reserva {
    if (valor <= 0n) throw new ErroOrcamento("RESERVA_INVALIDA", "Valor da reserva deve ser positivo");
    if (this.teto === 0n) throw new ErroOrcamento("TETO_ZERO", "Compras desativadas (teto 0)");
    if (valor > this.saldoDisponivel) throw erroSaldo(this.saldoDisponivel, valor);
    const id = String(++this.seq);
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
