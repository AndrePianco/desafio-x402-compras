import { ATUALIZADO_EM } from "./dados.js";

/** Catalogo GRATUITO: preco, cobertura e atualizacao de cada oferta paga. */
export function descreverOfertas(rede: string, asset: string, payTo: string) {
  const base = { moeda: "USDC (testnet)", rede, asset, payTo, atualizacao: ATUALIZADO_EM };
  return [
    { id: "cupons-publicos", metodo: "GET", rota: "/agregador/cupons", precoUsdc: "0.01",
      cobertura: "Cupons publicos das lojas A, B e C", ...base,
      util: "Escolher a loja. Mostra a regra publica, mas nao confirma que o carrinho do usuario e elegivel." },
    { id: "cupom-aplicavel", metodo: "POST", rota: "/loja/cupons/aplicaveis", precoUsdc: "0.03",
      cobertura: "Melhor cupom aceito por carrinho e perfil", ...base,
      corpo: { loja: "A|B|C", carrinho: [{ sku: "fone-bt-x1", qtd: 1 }], perfil: { primeiraCompra: true } },
      util: "Confirma o desconto real e o subtotal final de uma loja." },
    { id: "frete", metodo: "POST", rota: "/entregas/cotacoes", precoUsdc: "0.02",
      cobertura: "Frete e prazo para CEP brasileiro (8 digitos)", ...base,
      corpo: { cep: "01310100", finalistas: [{ loja: "A", subtotal: 200 }] },
      util: "So se o usuario quer entrega. Com retirada, nao compre." },
  ];
}
