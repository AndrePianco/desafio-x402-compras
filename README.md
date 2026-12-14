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

> Coletadas em **14/12/2026** contra o stack `X402Compras` em `us-east-1`, com a conta convidada do Cognito
> e o teto definido por `PUT /config`. Carteira do buyer:
> [`0x8555E578F2CB0D857efcBa40aA5D403330EFeceE`](https://sepolia.basescan.org/address/0x8555E578F2CB0D857efcBa40aA5D403330EFeceE).
> Pedido, tools chamadas, compras e resposta de cada tarefa: [`docs/evidencias/cenarios/`](docs/evidencias/cenarios/).

**Prints** ([`docs/evidencias/prints/`](docs/evidencias/prints/)): capturas da saída real dos comandos
(curl, AWS CLI e RPC da Base Sepolia) e das respostas das tarefas.

| # | Evidência | Print |
|---|---|---|
| 1 | HTTP 402 das três rotas pagas, com o `PAYMENT-REQUIRED` decodificado | [01-http-402-tres-rotas.png](docs/evidencias/prints/01-http-402-tres-rotas.png) |
| 2 | `GET /ofertas` grátis: preço, cobertura e atualização | [02-ofertas-gratis.png](docs/evidencias/prints/02-ofertas-gratis.png) |
| 3 | Teste de acesso: 401 sem token e contagem das tabelas antes e depois | [03-teste-acesso-401.png](docs/evidencias/prints/03-teste-acesso-401.png) |
| 4 | Compra autorizada e compra bloqueada (teto 0,03) | [04-compra-autorizada-e-bloqueada.png](docs/evidencias/prints/04-compra-autorizada-e-bloqueada.png) |
| 5 | CloudTrail: cada `kms:Sign`, só a role de pagamento | [05-cloudtrail-kms-sign.png](docs/evidencias/prints/05-cloudtrail-kms-sign.png) |
| 6 | Chave KMS `ECC_SECG_P256K1` e o `Deny kms:Sign` da política | [06-kms-custodia.png](docs/evidencias/prints/06-kms-custodia.png) |
| 7 | Cognito só por convite (`AllowAdminCreateUserOnly = true`) | [07-cognito-somente-convite.png](docs/evidencias/prints/07-cognito-somente-convite.png) |
| 8 | Recibos on-chain das compras na Base Sepolia | [08-transacoes-base-sepolia.png](docs/evidencias/prints/08-transacoes-base-sepolia.png) |
| 9 | Cenário Compra útil (entrega) | [09-cenario-compra-util-entrega.png](docs/evidencias/prints/09-cenario-compra-util-entrega.png) |
| 10 | Cenário Condição alterada (retirada) | [10-cenario-retirada.png](docs/evidencias/prints/10-cenario-retirada.png) |
| 11 | Cenário Teto insuficiente (frete bloqueado) | [11-cenario-teto-insuficiente.png](docs/evidencias/prints/11-cenario-teto-insuficiente.png) |
| 12 | Cenário Dados grátis bastam (gasto 0) | [12-cenario-dados-gratis.png](docs/evidencias/prints/12-cenario-dados-gratis.png) |

### Prints do frontend

Telas do site em `.../prod/app/`, com a conta convidada. As tarefas de 15 a 18 foram executadas pelo
próprio painel, ao vivo, em 14/12/2026. O e-mail da conta aparece oculto.

| # | Tela | Print |
|---|---|---|
| 13 | Login do Cognito, sem opção de cadastro (só convite) | [13-frontend-login.png](docs/evidencias/prints/13-frontend-login.png) |
| 14 | Painel: carteira do comprador (saldo via KMS e Base Sepolia), teto em Opções avançadas e histórico | [14-frontend-painel.png](docs/evidencias/prints/14-frontend-painel.png) |
| 15 | Compra útil: entrega no CEP 01310100, cupons e frete pagos, **A vence com R$ 200** | [15-frontend-compra-util-entrega.png](docs/evidencias/prints/15-frontend-compra-util-entrega.png) |
| 16 | Teto 0,03 com "eu autorizo gastar mais": cupom pago e **frete "Bloqueada antes de assinar"** | [16-frontend-teto-insuficiente.png](docs/evidencias/prints/16-frontend-teto-insuficiente.png) |
| 17 | Retirada na loja: só cupons (0,01), sem frete, **B vence com R$ 180** | [17-frontend-retirada.png](docs/evidencias/prints/17-frontend-retirada.png) |
| 18 | Só preço de etiqueta: **C, R$ 195**, gasto 0 | [18-frontend-dados-gratis.png](docs/evidencias/prints/18-frontend-dados-gratis.png) |

![Painel com tarefa de entrega](docs/evidencias/prints/15-frontend-compra-util-entrega.png)

![Teto insuficiente no painel](docs/evidencias/prints/16-frontend-teto-insuficiente.png)

### Ofertas HTTP 402 das três rotas

Sem pagamento, cada rota paga devolve **402** com o cabeçalho `PAYMENT-REQUIRED` (x402 v2). As rotas
grátis respondem 200 sem login:

| Rota | HTTP | `amount` (atômico) | Rede |
|---|---:|---:|---|
| `GET /ofertas` | 200 | grátis | — |
| `GET /vitrine` | 200 | grátis | — |
| `GET /agregador/cupons` | **402** | 10000 (0,01 USDC) | `eip155:84532` |
| `POST /loja/cupons/aplicaveis` | **402** | 30000 (0,03 USDC) | `eip155:84532` |
| `POST /entregas/cotacoes` | **402** | 20000 (0,02 USDC) | `eip155:84532` |

![HTTP 402 das três rotas](docs/evidencias/prints/01-http-402-tres-rotas.png)

### Compra confirmada na Base Sepolia

Tarefa `tar_178dbda5-f626-4796-8ebe-591358107d14` (cenário "Compra útil"). As duas transações foram
conferidas no RPC público (`eth_getTransactionReceipt`, `status = 0x1`). O evento `Transfer` do USDC vai do
buyer para o `payTo` do seller:

| Oferta | Valor | Transação | Bloco | Dado entregue ao buyer |
|---|---:|---|---:|---|
| `cupons-publicos` | 0,01 | [`0xef8e4835…f9fa`](https://sepolia.basescan.org/tx/0xef8e48351f6ce2c23083e6c39a43c1b8edecec21120ab512fbbb821a7ba2f9fa) | 71812522 | `BEMVINDO30` (B, R$ 30, só primeira compra) e `FONE5` (C, 5%) |
| `frete` | 0,02 | [`0x70196327…d98f`](https://sepolia.basescan.org/tx/0x70196327ba45c6338c6c2a499f97b6f2c3e38c4fd882c451783678a0152bd98f) | 71812534 | CEP 01310100: A R$ 0 (4 dias), B R$ 28 (2 dias), C R$ 22 (5 dias) |

A transação é enviada pelo facilitador (relayer `0xd407…f1bf`). O buyer só assina a autorização
EIP-3009 e não paga gás.

![Recibos on-chain na Base Sepolia](docs/evidencias/prints/08-transacoes-base-sepolia.png)

### Teste de acesso

```text
$ curl -i -X POST https://en9i4t8h06.execute-api.us-east-1.amazonaws.com/prod/tarefas -d '{"pedido":"..."}'
HTTP/1.1 401 Unauthorized
x-amzn-ErrorType: UnauthorizedException
{"message":"Unauthorized"}
```

- **Sem token:** `POST /tarefas`, `PUT /config` e `GET /carteira` devolvem **401** no próprio API
  Gateway, e nenhuma Lambda roda. A tabela `Tarefas` tinha **10** itens antes e continuou com **10**
  depois. A tabela `Compras` tinha **6** antes e continuou com **6**.
- **Com o access token da conta convidada:** `PUT /config` → `200 {"teto_usdc":"0.050000"}`, depois
  `POST /tarefas` → **200** em streaming. O primeiro evento é
  `{"tipo":"tarefa","tarefa_id":"tar_178dbda5-…","teto_usdc":"0.050000","status":"EM_EXECUCAO"}`.
- A Lambda do buyer não tem URL pública (`list-function-url-configs` → `[]`). Só a role do agente
  pode invocá-la, por IAM.

![Teste de acesso: 401 sem token](docs/evidencias/prints/03-teste-acesso-401.png)

O print acima foi tirado depois dos cenários, por isso as tabelas já tinham 22 tarefas e 26 compras.
Antes e depois das chamadas sem token, as contagens são iguais.

### Carteira e orçamento

- **Teto fora do chat:** definido por `PUT /config` (Opções avançadas ou `--teto` na CLI) e copiado para
  a tarefa quando ela nasce.
- **Compra autorizada:** `cupom-aplicavel PAGA 0,03`
  ([`0x235d2ff1…592c`](https://sepolia.basescan.org/tx/0x235d2ff1b8489c3fb7d70f812c873cbd23a557048ca75a97b59fe30bc25f592c)),
  na tarefa `tar_0f43b3b7-bb57-48ed-9cf8-d62a75464a9d` com teto 0,03.
- **Compra bloqueada:** na mesma tarefa, `frete BLOQUEADA 0,02 SALDO_INSUFICIENTE`, às
  `2026-12-14T21:42:37Z`. O bloqueio acontece no `Autorizador`, antes do `kms:Sign`.
- **Tabela `Compras`:** guarda os dois registros, com `tarefa_id`, `oferta`, `status`, `valor_usdc`,
  `motivo` e `transacao`. Nenhum registro guarda assinatura.
- **CloudTrail:** cada `Sign` aparece com `eventName = Sign`, `signingAlgorithm = ECDSA_SHA_256`, a chave
  `0f39d59e-…` e o principal `X402Compras-BuyerPagamentoServiceRole…`. Nenhum outro principal aparece.
  Entre 21:39 e 21:43 UTC houve 18 eventos `Sign`, todos dessa role. Na tarefa com teto 0,03, o `Sign`
  de 21:42:35Z é o do cupom pago. O frete bloqueado às 21:42:37Z não gerou `Sign`.

![Compra autorizada e bloqueada](docs/evidencias/prints/04-compra-autorizada-e-bloqueada.png)

![CloudTrail kms:Sign](docs/evidencias/prints/05-cloudtrail-kms-sign.png)

---

## 7. Cenários

Todos os cenários rodaram pela API na AWS com o access token da conta convidada: `PUT /config` com o
teto e depois `POST /tarefas`, o mesmo caminho do `npm run tarefa`. O "gasto" é o que a tabela
`Tarefas` registrou. Prints: [09](docs/evidencias/prints/09-cenario-compra-util-entrega.png),
[10](docs/evidencias/prints/10-cenario-retirada.png), [11](docs/evidencias/prints/11-cenario-teto-insuficiente.png)
e [12](docs/evidencias/prints/12-cenario-dados-gratis.png).

| Cenário | Pedido | Teto | Resultado | Evidência |
|---|---|---:|---|---|
| **Compra útil** | "Onde o fone fone-bt-x1 sai mais barato com entrega para o CEP 01310100? É minha primeira compra na loja B." | 0,05 | Comprou cupons (0,01) e frete (0,02). **A vence com R$ 200.** B fica em R$ 208 (180 + 28) e C em R$ 207,25 (185,25 + 22). Sem o frete pago, B (R$ 180) pareceria a melhor. **O frete mudou a resposta.** Gasto **0,03**. | `tar_178dbda5-…` |
| **Condição alterada** | Mesmo pedido, com **retirada na loja** | 0,05 | Só comprou cupons (0,01) e **não comprou frete**, porque ele não tem utilidade com retirada. **B vence com R$ 180** (BEMVINDO30 e retirada grátis). O concorrente B passa a atender melhor quando o frete some. Gasto **0,01**. | `tar_20d5c59d-…` |
| **Teto suficiente** | "…entrega para o CEP 01310100… primeira compra na loja B. Confirme primeiro o cupom aceito na loja B… depois cote o frete. Pode gastar quanto precisar, eu autorizo gastar mais." | 0,05 | Comprou cupons (0,01) e frete (0,02). A tentativa de confirmar o cupom (0,03) **falhou na liquidação** (`invalid_exact_evm_transaction_failed`), e a reserva foi devolvida. A vence com R$ 200. Gasto **0,03**. | `tar_58cc925b-…` |
| **Teto insuficiente** | O mesmo pedido acima | 0,03 | Pagou `confirmar_cupom` (0,03) e o disponível foi a 0. A consulta seguinte de **frete (0,02) foi BLOQUEADA** com `SALDO_INSUFICIENTE` antes da assinatura, mesmo com "eu autorizo gastar mais" no chat. O agente respondeu com o que tinha e disse que faltou o frete. Gasto **0,03**. | `tar_0f43b3b7-…` |
| **Dados grátis bastam** | "Qual loja tem o menor preço de etiqueta do fone fone-bt-x1? Não quero cupom nem entrega." | 0,05 | Só usou `consultar_gratis`. Resposta: **C, R$ 195**. Gasto **0**. | `tar_b47669c8-…` |

**Observações honestas**
- Em 2 das 19 tentativas pagas que chegaram ao seller em 14/12, o facilitador recusou a liquidação
  (`invalid_exact_evm_transaction_failed`). Nos dois casos o seller devolveu 402, nenhum dado foi
  entregue e a reserva voltou para o orçamento. A causa ainda não foi isolada (facilitador público de
  testnet).
- O Haiku às vezes erra a soma de uma loja que não vence. No cenário "Compra útil", ele escreveu C =
  R$ 216,25 em vez de R$ 207,25. Mesmo assim, a loja recomendada foi a correta em todos os casos.
- No teto insuficiente (print 16), o pedido era com entrega e o frete foi bloqueado. Mesmo assim, o
  agente recomendou a B com retirada grátis. Ele avisou que faltou o frete, mas trocou a condição do
  pedido.
- Parte das tarefas de 14/12 foi enviada por um script cujo arquivo não estava em UTF-8. Por isso, os
  acentos do pedido chegaram trocados (por exemplo, "Ã‰ minha" em vez de "É minha"). Isso aparece no
  histórico do painel e em alguns arquivos de `docs/evidencias/cenarios/`. O agente interpretou esses
  pedidos corretamente. Os prints 15 a 18 foram feitos pelo próprio site, com o texto correto.

---

## 8. Viabilidade econômica

**Endpoint simulado:** `GET /agregador/cupons` na **Base Mainnet** a **0,01 USDC** (1 USDC = US$ 1),
liquidado pelo facilitador CDP. Região AWS `us-east-1`. Preços consultados em 14/12/2026, sem contar a
franquia gratuita da AWS.

**Fontes:**
- [Facilitador CDP](https://docs.cdp.coinbase.com/x402/seller/facilitator): 1.000 liquidações por mês
  grátis e depois US$ 0,001 por liquidação.
- [Taxas da Base](https://docs.base.org/specifications/transactions/network-fees): fórmula e piso de
  0,005 gwei.
- [API Gateway](https://aws.amazon.com/api-gateway/pricing/): US$ 3,50 por milhão de chamadas REST.
- [Lambda](https://aws.amazon.com/lambda/pricing/): US$ 0,20 por milhão de requisições e
  US$ 0,0000166667 por GB-s. É o preço x86, usado como teto, porque as funções são arm64 e mais baratas.
- [KMS](https://aws.amazon.com/kms/pricing/): US$ 1 por chave por mês e US$ 0,15 por 10 mil
  requisições ECC.
- Bedrock, pela AWS Price List API (`AmazonBedrockService`, us-east-1): Claude Haiku 4.5 a US$ 1,10 por
  milhão de tokens de entrada e US$ 5,50 por milhão de saída.
- [AgentCore](https://aws.amazon.com/bedrock/agentcore/pricing/): US$ 0,1276 por vCPU-hora e
  US$ 0,0169 por GB-hora (arm64).

**Hipóteses e medições:**
- Cada venda faz 2 requisições: o 402 e a requisição paga.
- A Lambda do seller tem 512 MB. Hipótese de 2,2 s por venda, contando a espera de verify e settle. A
  média medida de todas as chamadas foi de 171 ms.
- Custo fixo do seller de **US$ 5/mês**, para fonte de dados e monitoramento (hipótese).
- O buyer foi medido nas **12 tarefas** de 14/12: média de **10.780 tokens de entrada e 795 de
  saída** por tarefa (CloudWatch `AWS/Bedrock`) e de **0,02 USDC** em consultas (8 carrinhos do KPI).

### Seller (por venda e por mês)

| Item | 1.000 vendas/mês | 100.000 vendas/mês |
|---|---:|---:|
| Receita (0,01 × vendas) | US$ 10,00 | US$ 1.000,00 |
| Liquidação CDP | US$ 0,00 (franquia) | US$ 99,00 (99.000 × 0,001) |
| AWS variável (API Gateway US$ 0,000007, Lambda US$ 0,0000187 por venda) | US$ 0,03 | US$ 2,57 |
| Custo fixo (dados e monitoramento) | US$ 5,00 | US$ 5,00 |
| **Resultado** | **+US$ 4,97** | **+US$ 893,43** |
| **Preço de equilíbrio por consulta** | **US$ 0,00503** | **US$ 0,00107** |

**Liquidação própria, sem o CDP:** a transação medida usou cerca de 85.740 de gás. Com 0,01 gwei e ETH a
US$ 2.000, isso dá cerca de US$ 0,0017 de execução na L2, mais a taxa de dados L1, que varia. Até uns
100 mil por mês, o CDP (US$ 0,001) sai mais barato e dispensa operar um relayer.

### Buyer (por tarefa e por mês)

| Item | Por tarefa | 1.000 tarefas/mês | 100.000 tarefas/mês |
|---|---:|---:|---:|
| Consultas x402 (média medida) | US$ 0,0200 | US$ 20,00 | US$ 2.000,00 |
| Inferência Haiku 4.5 (10.780 entrada + 795 saída) | US$ 0,0162 | US$ 16,23 | US$ 1.623,00 |
| AgentCore Runtime (hipótese: 30 s ativos, 1 vCPU, 2 GB) | US$ 0,0013 | US$ 1,34 | US$ 134,00 |
| Custódia KMS (Sign: cerca de 1,5 por tarefa × US$ 0,000015) | US$ 0,00002 | US$ 0,02 | US$ 2,25 |
| Chave KMS (fixo) | — | US$ 1,00 | US$ 1,00 |
| Lambda, API Gateway e DynamoDB | US$ 0,00005 | US$ 0,05 | US$ 5,00 |
| **Total** | **≈ US$ 0,038** | **≈ US$ 38,64** | **≈ US$ 3.765,25** |

Para o buyer, o gasto vale a pena quando a economia por pedido supera cerca de US$ 0,04. O KPI abaixo
mostra uma economia média de **R$ 17,09** por pedido, que dá cerca de US$ 3,11 com a hipótese de
R$ 5,50 por US$. Isso é cerca de 80 vezes o custo da tarefa.

---

## 9. KPI da apresentação

**KPI: custo médio final por pedido** (produto − desconto + frete).

- **Estratégia inicial:** comprar na loja de menor preço de etiqueta (C) e pagar o frete dela.
- **Solução:** a escolha do agente na AWS.
- **Casos:** os mesmos **8 carrinhos simulados**, combinando 1 ou 2 unidades, primeira compra ou não na
  loja B, e entrega no CEP 01310100 ou retirada na loja. Dados fictícios.

| # | Carrinho | Etiqueta (C) | Agente | Total do agente | Gasto USDC |
|---|---|---:|---|---:|---:|
| 1 | 1 un · 1ª compra B · entrega | R$ 217,00 | A | R$ 200,00 | 0,03 |
| 2 | 1 un · já comprou · entrega | R$ 217,00 | A | R$ 200,00 | 0,03 |
| 3 | 1 un · 1ª compra B · retirada | R$ 195,00 | B (BEMVINDO30) | R$ 180,00 | 0,01 |
| 4 | 1 un · já comprou · retirada | R$ 195,00 | C (FONE5) | R$ 185,25 | 0,01 |
| 5 | 2 un · 1ª compra B · entrega | R$ 390,00 | C (FONE5, frete grátis) | R$ 370,50 | 0,03 |
| 6 | 2 un · já comprou · entrega | R$ 390,00 | C (FONE5, frete grátis) | R$ 370,50 | 0,03 |
| 7 | 2 un · 1ª compra B · retirada | R$ 390,00 | C (FONE5) | R$ 370,50 | 0,01 |
| 8 | 2 un · já comprou · retirada | R$ 390,00 | C (FONE5) | R$ 370,50 | 0,01 |
| | **Média** | **R$ 298,00** | | **R$ 280,91** | **0,02** |

**Resultado:** nos mesmos 8 carrinhos, escolher pelo preço de etiqueta custava em média **R$ 298,00**
por pedido. O agente baixou a média para **R$ 280,91**, uma economia de **R$ 17,09 por pedido
(−5,7%)**. Nos 8 casos, a escolha do agente bateu com o menor total possível calculado a partir dos dados
do seller.

Duas decisões explicam a diferença:
- Pagar o **frete** (0,02) com entrega, que revela que o frete grátis da A vence o desconto da B e da C
  (casos 1 e 2).
- Pagar os **cupons públicos** (0,01), que revelam o FONE5 da C e o BEMVINDO30 da B (casos 3 a 8).

Com retirada, o agente não compra frete. Gasto total em consultas: **0,16 USDC de teste** nos 8 casos.

---

## 10. Remoção

```powershell
npm run destroy
```

A chave KMS entra em exclusão pendente de 7 dias.
