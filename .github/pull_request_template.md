## O que muda e por quê

<!-- Intenção da mudança. O "como" está no diff. -->

## Risco

- [ ] Mexe em IAM, KMS ou na política de assinatura do buyer
- [ ] Mexe no orçamento/autorizador (teto, reservas, allowlist de rede/ativo/destinatário)
- [ ] Mexe em Cognito ou no autorizador do API Gateway
- [ ] Adiciona dependência nova
- [ ] Muda o contrato x402 do seller (rotas, preços, corpo)

## Como foi validado

<!-- npm test, npm run typecheck, npm run synth, cenário reproduzido na AWS, etc. -->

> Deploy é **manual** (`npm run deploy` no terminal). Nenhum workflow faz deploy.
