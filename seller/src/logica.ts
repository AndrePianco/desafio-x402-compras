import { cupons, fretePorLoja, lojas, type Cupom } from "./dados.js";

export interface ItemCarrinho { sku: string; qtd: number; }

export function listarCupons(loja?: string) {
  return cupons.filter((c) => !loja || c.loja === loja.toUpperCase());
}

export function subtotal(lojaId: string, carrinho: ItemCarrinho[]): number | null {
  const loja = lojas.find((l) => l.id === lojaId);
  if (!loja) return null;
  let total = 0;
  for (const i of carrinho) {
    const p = loja.precos[i.sku];
    if (p === undefined) return null;
    total += p * i.qtd;
  }
  return total;
}

function desconto(c: Cupom, sub: number): number {
  return c.tipo === "fixo" ? Math.min(c.valor, sub) : +((sub * c.valor) / 100).toFixed(2);
}

/** Melhor cupom ACEITO para o carrinho e o perfil. `cupom: null` se nenhum vale. */
export function cupomAplicavel(lojaId: string, carrinho: ItemCarrinho[], primeiraCompra: boolean, hoje = "2026-12-07") {
  const sub = subtotal(lojaId, carrinho);
  if (sub === null) return { erro: "LOJA_OU_SKU_INVALIDO" };
  const validos = cupons.filter(
    (c) => c.loja === lojaId && c.validoAte >= hoje && sub >= c.minimo && (!c.somentePrimeiraCompra || primeiraCompra),
  );
  if (!validos.length) return { loja: lojaId, subtotal: sub, cupom: null, desconto: 0, subtotalComDesconto: sub };
  const melhor = validos.reduce((a, b) => (desconto(b, sub) > desconto(a, sub) ? b : a));
  const d = desconto(melhor, sub);
  return { loja: lojaId, subtotal: sub, cupom: melhor.codigo, desconto: d, subtotalComDesconto: +(sub - d).toFixed(2) };
}

export function cotarFrete(cep: string, finalistas: { loja: string; subtotal: number }[]) {
  const sul = /^[89]/.test(cep);
  return finalistas.map((f) => {
    const cfg = fretePorLoja[f.loja];
    const loja = lojas.find((l) => l.id === f.loja);
    if (!cfg || !loja) return { loja: f.loja, erro: "LOJA_INVALIDA" };
    const gratis = loja.freteGratisAcima !== null && f.subtotal >= loja.freteGratisAcima;
    return { loja: f.loja, frete: gratis ? 0 : cfg.base + (sul ? 5 : 0), prazoDias: cfg.prazoDias + (sul ? 1 : 0) };
  });
}

/** Vitrine GRATUITA: preco de etiqueta e politica publica de entrega. Sem cupons nem frete por CEP. */
export function vitrine() {
  return lojas.map((l) => ({
    loja: l.id,
    nome: l.nome,
    precos: l.precos,
    freteGratisAcima: l.freteGratisAcima,
    retiradaGratis: l.retiradaGratis,
  }));
}
