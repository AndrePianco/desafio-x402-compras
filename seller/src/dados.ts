/** Dados FICTICIOS do seller (trilha Compras). Nada aqui vem de lojas reais. */

export interface Loja {
  id: string;
  nome: string;
  precos: Record<string, number>; // sku -> preco em BRL
  freteGratisAcima: number | null; // null = nunca tem frete gratis
  retiradaGratis: boolean; // retirada na loja sem custo
}
export interface Cupom {
  codigo: string;
  loja: string;
  tipo: "percentual" | "fixo";
  valor: number;
  somentePrimeiraCompra: boolean;
  minimo: number;
  validoAte: string;
  regra: string;
}

export const lojas: Loja[] = [
  { id: "A", nome: "Loja A", precos: { "fone-bt-x1": 200 }, freteGratisAcima: 0, retiradaGratis: false },
  { id: "B", nome: "Loja B", precos: { "fone-bt-x1": 210 }, freteGratisAcima: null, retiradaGratis: true },
  { id: "C", nome: "Loja C", precos: { "fone-bt-x1": 195 }, freteGratisAcima: 250, retiradaGratis: true },
];

export const cupons: Cupom[] = [
  { codigo: "BEMVINDO30", loja: "B", tipo: "fixo", valor: 30, somentePrimeiraCompra: true, minimo: 100, validoAte: "2026-12-31", regra: "R$ 30 off na primeira compra, minimo R$ 100" },
  { codigo: "FONE5", loja: "C", tipo: "percentual", valor: 5, somentePrimeiraCompra: false, minimo: 0, validoAte: "2026-12-31", regra: "5% off em audio" },
];

/** Frete ficticio por loja. CEPs que comecam com 8 ou 9 (Sul) custam R$ 5 e 1 dia a mais. */
export const fretePorLoja: Record<string, { base: number; prazoDias: number }> = {
  A: { base: 0, prazoDias: 4 },
  B: { base: 28, prazoDias: 2 },
  C: { base: 22, prazoDias: 5 },
};
export const ATUALIZADO_EM = "2026-12-07";
