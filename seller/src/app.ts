import express from "express";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { z } from "zod";
import { cotarFrete, cupomAplicavel, listarCupons, vitrine } from "./logica.js";
import { ATUALIZADO_EM } from "./dados.js";
import { descreverOfertas } from "./ofertas.js";

export const REDE = "eip155:84532" as const; // Base Sepolia
export const USDC_BASE_SEPOLIA = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";

export interface ConfigSeller {
  payTo: string;
  facilitatorUrl: string;
}

const carrinhoSchema = z.object({
  loja: z.enum(["A", "B", "C"]),
  carrinho: z.array(z.object({ sku: z.string(), qtd: z.number().int().positive() })).min(1),
  perfil: z.object({ primeiraCompra: z.boolean() }),
});
const freteSchema = z.object({
  cep: z.string().regex(/^\d{8}$/),
  finalistas: z.array(z.object({ loja: z.string(), subtotal: z.number().nonnegative() })).min(1),
});

export function criarApp(cfg: ConfigSeller) {
  const app = express();
  app.use(express.json());

  // Rotas gratuitas: sem paywall e sem login.
  app.get("/health", (_req, res) => res.json({ ok: true }));
  app.get("/ofertas", (_req, res) => res.json(descreverOfertas(REDE, USDC_BASE_SEPOLIA, cfg.payTo)));
  app.get("/vitrine", (_req, res) =>
    res.json({ atualizacao: ATUALIZADO_EM, moeda: "BRL", gratis: true, lojas: vitrine() }),
  );

  const preco = (usd: string, descricao: string) => ({
    accepts: [{ scheme: "exact" as const, price: `$${usd}`, network: REDE, payTo: cfg.payTo }],
    description: descricao,
    mimeType: "application/json",
  });
  const servidor = new x402ResourceServer(new HTTPFacilitatorClient({ url: cfg.facilitatorUrl })).register(
    REDE,
    new ExactEvmScheme(),
  );
  app.use(
    paymentMiddleware(
      {
        "GET /agregador/cupons": preco("0.01", "Cupons publicos de varias lojas"),
        "POST /loja/cupons/aplicaveis": preco("0.03", "Melhor cupom aceito para carrinho e perfil"),
        "POST /entregas/cotacoes": preco("0.02", "Frete e prazo para o CEP"),
      },
      servidor,
    ),
  );

  // Daqui para baixo o pagamento ja foi verificado pelo middleware.
  app.get("/agregador/cupons", (req, res) => res.json({ cupons: listarCupons(req.query.loja as string | undefined) }));
  app.post("/loja/cupons/aplicaveis", (req, res) => {
    const p = carrinhoSchema.safeParse(req.body);
    if (!p.success) return res.status(400).json({ erro: "CORPO_INVALIDO" });
    res.json(cupomAplicavel(p.data.loja, p.data.carrinho, p.data.perfil.primeiraCompra));
  });
  app.post("/entregas/cotacoes", (req, res) => {
    const p = freteSchema.safeParse(req.body);
    if (!p.success) return res.status(400).json({ erro: "CORPO_INVALIDO" });
    res.json({ cotacoes: cotarFrete(p.data.cep, p.data.finalistas) });
  });
  return app;
}
