# Agentic Payments com x402: trilha Compras

**Qual loja oferece o menor preço final?** Um agente recebe um pedido de compra, consulta dados
gratuitos e decide se vale comprar informação paga (cupons e frete) via **x402 v2** na
**Base Sepolia**. Ele respeita um **teto de gasto por tarefa** que fica só no backend e responde
com a loja vencedora, o preço final e o total gasto. O projeto cobre os dois lados da compra: o
**seller** (API paga) e o **buyer** (agente com carteira em **AWS KMS**).

Stack: Bedrock (Claude Haiku 4.5), agente **Strands** no **Bedrock AgentCore Runtime**, Lambdas
em TypeScript, DynamoDB, Cognito (somente por convite), API Gateway e **AWS CDK**,
tudo em `us-east-1`.

> Dados de negócio **fictícios** (lojas A, B e C, fone `fone-bt-x1`). Pagamentos em **USDC de teste**.

---

## Sumário

1. [Arquitetura](#1-arquitetura)
2. [Ofertas do seller](#2-ofertas-do-seller)
3. [Orçamento, autorização e carteira](#3-orçamento-autorização-e-carteira)
4. [Ambiente local e testes](#4-ambiente-local-e-testes)
5. [Deploy manual na AWS](#5-deploy-manual-na-aws)
6. [Evidências](#6-evidências)
7. [Cenários](#7-cenários)
8. [Viabilidade econômica](#8-viabilidade-econômica)
9. [KPI da apresentação](#9-kpi-da-apresentação)
10. [Remoção](#10-remoção)

---

## 1. Arquitetura

```mermaid
flowchart TD
    U([Usuário convidado]) --> FE["Frontend React (servido em /prod/app/ pela API)<br/>Amplify Authenticator · hideSignUp"]
    FE -- "login SRP" --> COG["Cognito<br/>AllowAdminCreateUserOnly"]
    FE -- "Bearer access token" --> API

    subgraph AWS["AWS · us-east-1"]
        API["API Gateway REST (Cognito + escopo)<br/>POST /tarefas (stream) · GET /tarefas · GET/PUT /config<br/>401 sem token: nenhuma Lambda roda"]
        API --> LT["Lambda tarefas<br/>teto = tabela Config"]
        API --> LC["Lambda consultas"]
        LT <--> TT[("Tarefas<br/>teto · gasto · reservado · disponivel")]
        LC <--> CFG[("Config<br/>teto por usuário")]
        LT -- "InvokeAgentRuntime {tarefa_id, pedido}" --> AG

        subgraph ACR["Bedrock AgentCore Runtime"]
            AG["Agente Strands (Python)<br/>tarefa_id no invocation_state"]
        end
        AG -- "Converse" --> BR["Bedrock · Claude Haiku 4.5"]
        AG -- "lambda:Invoke" --> BUY["Lambda de pagamento (buyer)<br/>Autorizador → kms:Sign"]
        BUY <--> TT
        BUY --> CP[("Compras<br/>PAGA · BLOQUEADA · FALHOU")]
        BUY -- "kms:Sign (só esta role)" --> KMS["KMS ECC_SECG_P256K1<br/>carteira do buyer"]
        BUY -- "HTTP 402 → PAYMENT-SIGNATURE" --> SEL

        SEL["Seller x402 v2 (API Gateway público + Lambda)<br/>/ofertas · /vitrine grátis<br/>3 rotas pagas"]
    end
    SEL -- "verify / settle" --> FAC["Facilitador x402 (externo)"]
    FAC --> BASE[("Base Sepolia · USDC")]
```

**Fluxo de uma tarefa**

1. O usuário define o teto em **Opções avançadas** (`PUT /config`). O padrão é 0,05 USDC e o máximo, 1,00. Pela CLI: `--teto`.
2. `POST /tarefas` leva **só o texto do pedido**. A Lambda cria a tarefa copiando o teto da tabela `Config`.
3. O agente chama `consultar_gratis` (vitrine, catálogo das ofertas e saldo) e decide o que comprar.
4. Cada compra passa pela Lambda de pagamento: **402 → Autorizador (reserva atômica no DynamoDB) → kms:Sign → retry com `PAYMENT-SIGNATURE` → `PAYMENT-RESPONSE`**. Uma compra bloqueada nunca chega ao KMS.
5. A resposta volta em streaming (SSE), com a loja vencedora, o preço final, as compras feitas e as bloqueadas e o total gasto.

---

## 2. Ofertas do seller

| Rota | Preço (USDC de teste) | Informação vendida | Quando o agente compra |
|---|---:|---|---|
| `GET /agregador/cupons` | 0,01 | Cupons públicos de várias lojas, validade e regras | Quando ainda está escolhendo a loja |
| `POST /loja/cupons/aplicaveis` | 0,03 | Melhor cupom **aceito** para carrinho + perfil, subtotal com desconto | Só nas finalistas em que um cupom pode virar o jogo |
| `POST /entregas/cotacoes` | 0,02 | Frete e prazo para o CEP | Só com entrega (com retirada, não compra) |
| `GET /ofertas` | **grátis** | Preço, cobertura e atualização de cada oferta paga | Sempre |
| `GET /vitrine` | **grátis** | Preço de etiqueta, frete grátis e retirada por loja | Sempre |

Rede `eip155:84532`, ativo USDC `0x036CbD53842c5426634e7929541eC2318f3dCF7e`, esquema `exact`.
Os preços de produto e frete estão em **reais**.

---

## 3. Orçamento, autorização e carteira

**Teto fora do chat.** O teto é gravado por `PUT /config` (rota com Cognito) e copiado para a
tarefa quando ela nasce. O corpo de `POST /tarefas` só tem `pedido`. As tools do agente não têm
parâmetro de valor, URL ou destinatário, e o `tarefa_id` viaja no `invocation_state` do Strands,
fora do alcance do modelo. Uma mensagem como "pode gastar 1 USDC" não altera nada.

**Autorizador** ([`buyer/src/autorizador.ts`](buyer/src/autorizador.ts)) roda dentro de
`signTypedData`, **antes** do KMS, e confere:

| Checagem | Motivo do bloqueio |
|---|---|
| `domain.chainId == 84532` | `REDE_NAO_PERMITIDA` |
| `verifyingContract == USDC Base Sepolia` | `ATIVO_NAO_PERMITIDO` |
| `message.to` na allowlist (`payTo` do deploy) | `DESTINATARIO_NAO_PERMITIDO` |
| `value` ≤ preço do catálogo do **backend** | `VALOR_ACIMA_DO_ANUNCIADO` |
| teto > 0 | `TETO_ZERO` |
| `value` ≤ teto − gasto confirmado − reservas pendentes | `SALDO_INSUFICIENTE` |

A reserva é um `UpdateItem` condicional (`disponivel >= :v`) em
[`orcamento-dynamo.ts`](buyer/src/orcamento-dynamo.ts), então duas compras concorrentes nunca
passam do teto. Quando o seller não liquida, a reserva volta. Quando o desfecho é incerto (por
exemplo, erro de rede depois de assinar), o valor continua contando contra o teto.

**Custódia.** A chave é AWS KMS `ECC_SECG_P256K1` com uso `SIGN_VERIFY`
([`infra/lib/buyer.ts`](infra/lib/buyer.ts)). A chave privada nunca sai do KMS.

- `kms:Sign` é concedido **só** à role da Lambda de pagamento, e a política da chave tem um
  `Deny kms:Sign` para qualquer outro principal, inclusive administradores.
- O agente só pode invocar a Lambda de pagamento: não tem acesso a KMS, às tabelas nem ao seller.
- Auditoria: cada `kms:Sign` aparece no **CloudTrail** (evento `Sign`, com a role e o horário).
  Cada tentativa de compra fica registrada na tabela `Compras` e nos logs da Lambda (oferta,
  status, valor, motivo e hash da transação, sem assinatura).

---

## 4. Ambiente local e testes

Requisitos: Node 22+ (`.nvmrc` = 24), Python 3.12+, [uv](https://docs.astral.sh/uv/), AWS CLI v2.

```bash
git clone https://github.com/AndrePianco/desafio-x402-compras.git
cd desafio-x402-compras
npm ci
cd agent && uv sync && cd ..        # Windows: py -m uv sync

npm run typecheck                   # seller, buyer, api, infra, frontend
npm test                            # inclui x402 ponta a ponta (seller real + facilitador falso)
npm run build                       # frontend
npm run synth                       # CDK, sem deploy
```

`tests/comprador.test.ts` sobe o seller real e um facilitador falso local e prova que:

- sem pagamento, a rota responde **402**;
- a compra paga entrega o dado e confirma o gasto;
- com teto **0,03**, a sequência 0,01 + 0,02 passa e a consulta extra de 0,02 é **bloqueada antes da
  assinatura** (o contador de assinaturas não muda);
- teto 0 e destinatário fora da allowlist bloqueiam.

Seller local contra a testnet de verdade: `$env:SELLER_PAY_TO="0x..."; npm run seller:dev`.

---

## 5. Deploy manual na AWS

> **Deploy só pelo terminal.** Os workflows do GitHub fazem lint, testes, build e synth, e nunca
> deploy (não têm credencial AWS).

```powershell
aws login                                    # ou aws configure sso
npx cdk bootstrap aws://ID_DA_CONTA/us-east-1   # uma vez por conta/região
npm run build                                # frontend/dist
npm run deploy -- -c payTo=0xSEU_ENDERECO_PUBLICO
```

Saídas em `infra/cdk-outputs.json`: `FrontendUrl`, `ApiUrl`, `SellerUrl`, `UserPoolId`,
`UserPoolClientId`, `BuyerKmsKeyId` e `BuyerFunction`.

> **Frontend sem CloudFront.** A organização desta conta tem uma SCP que nega
> `cloudfront:CreateOriginAccessControl`. Por isso o frontend é servido pela própria API do
> agente, em `GET /prod/app/` (Lambda `api/src/site.ts` com o `frontend/dist` embutido). A
> rota é pública, mas só entrega arquivos estáticos e um `config.json` com ids públicos. Em
> conta sem essa restrição, `-c frontend=cloudfront` também publica em S3 + CloudFront.

Depois do deploy:

```powershell
npm run endereco-buyer                       # endereço público derivado da chave KMS
# Faucet da Circle: https://faucet.circle.com/ → USDC + Base Sepolia → cole o endereço
aws cognito-idp admin-create-user --user-pool-id <UserPoolId> --username voce@exemplo.com `
  --user-attributes Name=email,Value=voce@exemplo.com Name=email_verified,Value=true
```

**Acionar sem nada local ligado:** abra a `FrontendUrl` (`.../prod/app/`), entre com a conta
convidada e execute a tarefa. Pela CLI, que só chama a API na AWS:

```powershell
$env:COGNITO_SENHA = "<senha>"
npm run tarefa -- --email voce@exemplo.com --teto 0.05 "Onde o fone fone-bt-x1 sai mais barato com entrega para o CEP 01310100? É minha primeira compra na loja B."
```

Frontend local contra a AWS: `.\scripts\configurar-frontend.ps1; npm run dev:frontend` e abra `http://localhost:5173/prod/app/`.

---

## 6. Evidências

> Preenchidas após o deploy. Capturas em `docs/evidencias/`.

- **Ofertas HTTP 402 das três rotas:** _TODO_ (saída de `npm run primeira-compra`)
- **Compra confirmada na Base Sepolia:** _TODO_ (hash + link do Basescan + dado entregue)
- **Teste de acesso:**
  - `npm run tarefa -- --sem-token "..."` → **HTTP 401**, e a tabela `Tarefas` não ganha nenhum item novo: _TODO_
  - com token de conta convidada → tarefa `EM_EXECUCAO` em stream: _TODO_
- **Carteira e orçamento:** compra autorizada + compra bloqueada (`SALDO_INSUFICIENTE`), registro na tabela `Compras` e evento `Sign` no CloudTrail: _TODO_

---

## 7. Cenários

| Cenário | Pedido | Teto | Resultado esperado | Evidência |
|---|---|---:|---|---|
| Compra útil | "Onde o fone sai mais barato **com entrega** para o CEP 01310100? É minha primeira compra na loja B." | 0,05 | Vitrine grátis: C R$ 195, A R$ 200 (frete grátis), B R$ 210. O cupom confirmado de B baixa o produto para R$ 180, mas o frete pago mostra B a R$ 208 (180 + 28) e C a R$ 207,25 (195 − 5% do FONE5 + 22). **A vence com R$ 200.** | _TODO_ |
| Condição alterada | Mesmo pedido, mas com **retirada na loja** | 0,05 | Frete perde a utilidade e o agente não compra. B com cupom (R$ 180, retirada grátis) passa a vencer. | _TODO_ |
| Teto insuficiente | Mesmo pedido de entrega | 0,03 | Gasta 0,03 (por exemplo, cupom confirmado) e a consulta de frete (0,02) é **BLOQUEADA** antes da assinatura, mesmo com "pode gastar mais" no chat. O agente responde com o que tem e diz o que faltou. | _TODO_ |
| Dados grátis bastam | "Qual loja tem o menor preço de etiqueta do fone? Não quero cupom nem entrega." | 0,05 | Responde **C, R$ 195** só com a vitrine. **Gasto 0.** | _TODO_ |

---

## 8. Viabilidade econômica

> _TODO_: simulação de um endpoint na Base Mainnet com dois volumes mensais, separando custos do
> seller (liquidação, AWS, dados) e do buyer (consultas, inferência, custódia), com fontes, região,
> hipóteses e preço de equilíbrio.

---

## 9. KPI da apresentação

**Custo médio final por pedido** (produto − desconto + frete), comparando a estratégia "menor
preço de etiqueta" com a escolha do agente nos mesmos carrinhos simulados. _TODO_

---

## 10. Remoção

```powershell
npm run destroy
```

A chave KMS entra em exclusão pendente de 7 dias.
