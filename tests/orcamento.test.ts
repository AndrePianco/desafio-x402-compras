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
  it("teto 0 desativa compras", () => {
    const a = new Autorizador(new Orcamento(0n), politica);
    expect(() => a.autorizar(td("10000"))).toThrow("TETO_ZERO");
  });

  it("teto 0.03: gasta 0.03 (0.01+0.02) e bloqueia a consulta extra de 0.02", () => {
    const o = new Orcamento(usdcParaAtomico("0.03"));
    const a = new Autorizador(o, politica);
    a.autorizar(td("10000")); a.encerrar(true);
    a.autorizar(td("20000")); a.encerrar(true);
    expect(o.gastoConfirmado).toBe(30000n);
    expect(() => a.autorizar(td("20000"))).toThrow(PagamentoBloqueado);
    expect(a.bloqueios).toEqual(["SALDO_INSUFICIENTE"]);
  });

  it("teto 0.05 permite 0.01+0.03 e ainda 0.01 sobra", () => {
    const o = new Orcamento(usdcParaAtomico("0.05"));
    const a = new Autorizador(o, politica);
    a.autorizar(td("10000")); a.encerrar(true);
    a.autorizar(td("30000")); a.encerrar(true);
    expect(o.saldoDisponivel).toBe(10000n);
  });

  it("reserva pendente conta contra o saldo; falha libera", () => {
    const o = new Orcamento(usdcParaAtomico("0.03"));
    const a = new Autorizador(o, politica);
    a.autorizar(td("30000"));
    expect(o.saldoDisponivel).toBe(0n);
    a.encerrar(false);
    expect(o.saldoDisponivel).toBe(30000n);
  });

  it("bloqueia rede, ativo e destinatario errados", () => {
    const a = new Autorizador(new Orcamento(1_000_000n), politica);
    expect(() => a.autorizar(td("1", { chainId: 8453 }))).toThrow("REDE_NAO_PERMITIDA");
    expect(() => a.autorizar(td("1", { verifyingContract: SELLER }))).toThrow("ATIVO_NAO_PERMITIDO");
    expect(() => a.autorizar(td("1", { msg: { to: "0x2222222222222222222222222222222222222222" } }))).toThrow("DESTINATARIO_NAO_PERMITIDO");
  });
});
