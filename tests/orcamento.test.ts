import { describe, expect, it } from "vitest";
import { Autorizador, PagamentoBloqueado } from "../buyer/src/autorizador.js";
import { Orcamento, usdcParaAtomico } from "../buyer/src/orcamento.js";

const USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const SELLER = "0x1111111111111111111111111111111111111111";
const politica = { chainId: 84532, asset: USDC, destinatarios: [SELLER] };
const td = (valor: string, over: Record<string, unknown> = {}) => ({
  domain: { chainId: 84532, verifyingContract: USDC, ...over },
  message: { to: SELLER, value: valor, ...(over.msg as object) },
});

describe("orcamento", () => {
  it("teto 0 desativa compras", async () => {
    const a = new Autorizador(new Orcamento(0n), politica);
    await expect(a.autorizar(td("10000"))).rejects.toThrow("TETO_ZERO");
  });

  it("teto 0.03: gasta 0.03 (0.01+0.02) e bloqueia a consulta extra de 0.02", async () => {
    const o = new Orcamento(usdcParaAtomico("0.03"));
    const a = new Autorizador(o, politica);
    await a.autorizar(td("10000")); await a.encerrar(true);
    await a.autorizar(td("20000")); await a.encerrar(true);
    expect(o.gastoConfirmado).toBe(30000n);
    await expect(a.autorizar(td("20000"))).rejects.toThrow(PagamentoBloqueado);
    expect(a.bloqueios.map((b) => b.motivo)).toEqual(["SALDO_INSUFICIENTE"]);
  });

  it("teto 0.05 permite 0.01+0.03 e ainda 0.01 sobra", async () => {
    const o = new Orcamento(usdcParaAtomico("0.05"));
    const a = new Autorizador(o, politica);
    await a.autorizar(td("10000")); await a.encerrar(true);
    await a.autorizar(td("30000")); await a.encerrar(true);
    expect(o.saldoDisponivel).toBe(10000n);
  });

  it("reserva pendente conta contra o saldo; falha libera", async () => {
    const o = new Orcamento(usdcParaAtomico("0.03"));
    const a = new Autorizador(o, politica);
    await a.autorizar(td("30000"));
    expect(o.saldoDisponivel).toBe(0n);
    await a.encerrar(false);
    expect(o.saldoDisponivel).toBe(30000n);
  });

  it("bloqueia rede, ativo, destinatario e valor acima do anunciado", async () => {
    const a = new Autorizador(new Orcamento(1_000_000n), politica);
    await expect(a.autorizar(td("1", { chainId: 8453 }))).rejects.toThrow("REDE_NAO_PERMITIDA");
    await expect(a.autorizar(td("1", { verifyingContract: SELLER }))).rejects.toThrow("ATIVO_NAO_PERMITIDO");
    await expect(
      a.autorizar(td("1", { msg: { to: "0x2222222222222222222222222222222222222222" } })),
    ).rejects.toThrow("DESTINATARIO_NAO_PERMITIDO");
    const b = new Autorizador(new Orcamento(1_000_000n), { ...politica, valorMaximo: 10_000n });
    await expect(b.autorizar(td("20000"))).rejects.toThrow("VALOR_ACIMA_DO_ANUNCIADO");
  });
});
