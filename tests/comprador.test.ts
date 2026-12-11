import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { comprar } from "../buyer/src/comprador.js";
import { Orcamento, usdcParaAtomico } from "../buyer/src/orcamento.js";
import { criarApp } from "../seller/src/app.js";

/**
 * Fluxo x402 v2 de ponta a ponta, sem rede: seller real + facilitador falso
 * local (aceita qualquer assinatura e devolve um hash ficticio). Prova que o
 * 402 e honrado, que o teto bloqueia ANTES de assinar e que o dado chega.
 */
const PAY_TO = "0x1111111111111111111111111111111111111111";
const conta = privateKeyToAccount(generatePrivateKey()); // chave efemera so do teste

let servidores: Server[] = [];
let sellerUrl = "";
let assinaturas = 0;
let liquidacoes = 0;

const ouvir = (app: express.Express) =>
  new Promise<string>((ok) => {
    const s = app.listen(0, () => ok(`http://127.0.0.1:${(s.address() as AddressInfo).port}`));
    servidores.push(s);
  });

beforeAll(async () => {
  const fac = express();
  fac.use(express.json());
  fac.get("/supported", (_q, r) =>
    r.json({ kinds: [{ x402Version: 2, scheme: "exact", network: "eip155:84532" }], extensions: [], signers: {} }),
  );
  fac.post("/verify", (_q, r) => r.json({ isValid: true, payer: conta.address }));
  fac.post("/settle", (_q, r) => {
    liquidacoes++;
    r.json({ success: true, transaction: `0x${"ab".repeat(32)}`, network: "eip155:84532", payer: conta.address });
  });
  const facUrl = await ouvir(fac);
  sellerUrl = await ouvir(criarApp({ payTo: PAY_TO, facilitatorUrl: facUrl }));
});

afterAll(() => {
  for (const s of servidores) s.close();
  servidores = [];
});

const deps = (orcamento: Orcamento, payTo = PAY_TO) => ({
  sellerUrl,
  endereco: conta.address,
  orcamento,
  payTo,
  assinar: async (td: Parameters<typeof conta.signTypedData>[0]) => {
    assinaturas++;
    return conta.signTypedData(td);
  },
});

const carrinho = { loja: "B", carrinho: [{ sku: "fone-bt-x1", qtd: 1 }], perfil: { primeiraCompra: true } };
const frete = { cep: "01310100", finalistas: [{ loja: "A", subtotal: 200 }, { loja: "B", subtotal: 180 }] };

describe("comprar (x402 v2 ponta a ponta, facilitador falso)", () => {
  it("rota paga responde 402 sem pagamento", async () => {
    const r = await fetch(`${sellerUrl}/agregador/cupons`);
    expect(r.status).toBe(402);
    expect(r.headers.get("payment-required")).toBeTruthy();
  });

  it("compra o cupom aplicavel e entrega o dado", async () => {
    const o = new Orcamento(usdcParaAtomico("0.05"));
    const c = await comprar("cupom-aplicavel", carrinho, deps(o));
    expect(c.status).toBe("PAGA");
    expect(c.valorUsdc).toBe("0.030000");
    expect(c.transacao).toMatch(/^0x/);
    expect((c.dados as { subtotalComDesconto: number }).subtotalComDesconto).toBe(180);
    expect(o.gastoConfirmado).toBe(30_000n);
  });

  it("teto 0.03: gasta 0.01 + 0.02 e bloqueia a consulta extra de 0.02 antes de assinar", async () => {
    const o = new Orcamento(usdcParaAtomico("0.03"));
    expect((await comprar("cupons-publicos", undefined, deps(o))).status).toBe("PAGA");
    expect((await comprar("frete", frete, deps(o))).status).toBe("PAGA");
    const antes = { assinaturas, liquidacoes };
    const bloqueada = await comprar("frete", frete, deps(o));
    expect(bloqueada.status).toBe("BLOQUEADA");
    expect(bloqueada.motivo).toBe("SALDO_INSUFICIENTE");
    expect({ assinaturas, liquidacoes }).toEqual(antes); // nada assinado, nada liquidado
    expect(o.gastoConfirmado).toBe(30_000n);
  });

  it("teto 0 desativa compras", async () => {
    const c = await comprar("cupons-publicos", undefined, deps(new Orcamento(0n)));
    expect(c).toMatchObject({ status: "BLOQUEADA", motivo: "TETO_ZERO" });
  });

  it("destinatario fora da allowlist e bloqueado", async () => {
    const c = await comprar(
      "cupons-publicos",
      undefined,
      deps(new Orcamento(usdcParaAtomico("1")), "0x2222222222222222222222222222222222222222"),
    );
    expect(c).toMatchObject({ status: "BLOQUEADA", motivo: "DESTINATARIO_NAO_PERMITIDO" });
  });

  it("5xx do seller antes do 402 e repetido uma vez, sem assinar duas vezes", async () => {
    let chamadas = 0;
    const instavel: typeof fetch = async (u, i) => {
      chamadas++;
      return chamadas === 1 ? new Response("{}", { status: 503 }) : fetch(u, i);
    };
    const antes = assinaturas;
    const c = await comprar("cupons-publicos", undefined, { ...deps(new Orcamento(usdcParaAtomico("0.05"))), fetch: instavel });
    expect(c.status).toBe("PAGA");
    expect(assinaturas - antes).toBe(1);
  });

  it("seller com facilitador fora do ar responde 503 e se recupera depois", async () => {
    let fora = true;
    const fac = express();
    fac.get("/supported", (_q, r) =>
      fora
        ? r.status(500).json({ erro: "fora" })
        : r.json({ kinds: [{ x402Version: 2, scheme: "exact", network: "eip155:84532" }], extensions: [], signers: {} }),
    );
    const app = criarApp({ payTo: PAY_TO, facilitatorUrl: await ouvir(fac) });
    await expect(app.preparar()).rejects.toThrow();
    const url = await ouvir(app);
    expect((await fetch(`${url}/agregador/cupons`)).status).toBe(503);
    expect((await fetch(`${url}/vitrine`)).status).toBe(200); // rota gratis nao depende do facilitador
    fora = false;
    expect((await fetch(`${url}/agregador/cupons`)).status).toBe(402);
  });

  it("vitrine e ofertas sao gratuitas", async () => {
    expect((await fetch(`${sellerUrl}/vitrine`)).status).toBe(200);
    expect((await fetch(`${sellerUrl}/ofertas`)).status).toBe(200);
  });
});
