import { describe, expect, it } from "vitest";
import { cotarFrete, cupomAplicavel } from "../seller/src/logica.js";

const fone = [{ sku: "fone-bt-x1", qtd: 1 }];

describe("logica do seller (cenario do enunciado)", () => {
  it("B primeira compra: R$ 180 no produto", () => {
    expect(cupomAplicavel("B", fone, true).subtotalComDesconto).toBe(180);
  });
  it("B sem primeira compra: cupom nao vale", () => {
    expect(cupomAplicavel("B", fone, false).cupom).toBeNull();
  });
  it("com entrega A vence (200 gratis vs 180+28)", () => {
    const [a, b] = cotarFrete("01310100", [{ loja: "A", subtotal: 200 }, { loja: "B", subtotal: 180 }]) as { frete: number }[];
    expect(200 + a.frete).toBeLessThan(180 + b.frete);
  });
});
