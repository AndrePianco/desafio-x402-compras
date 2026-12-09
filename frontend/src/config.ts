import { Amplify } from "aws-amplify";

/**
 * config.json vem da Lambda do site (na AWS) ou de scripts/configurar-frontend.ps1 (local).
 * Nada aqui e segredo: user pool, client publico e URLs das APIs.
 */
export interface Config {
  region: string;
  userPoolId: string;
  userPoolClientId: string;
  apiUrl: string;
  sellerUrl: string;
}

export let config: Config;

export async function carregarConfig() {
  const r = await fetch(`${import.meta.env.BASE_URL}config.json`, { cache: "no-store" });
  if (!r.ok) throw new Error("config.json nao encontrado");
  config = await r.json();
  config.apiUrl = config.apiUrl.replace(/\/+$/, "");
  Amplify.configure({
    Auth: { Cognito: { userPoolId: config.userPoolId, userPoolClientId: config.userPoolClientId, loginWith: { email: true } } },
  });
}
