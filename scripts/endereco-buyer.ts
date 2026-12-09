/**
 * Mostra o endereco PUBLICO da carteira do buyer (derivado da chave KMS).
 * Use-o no faucet da Circle (USDC, Base Sepolia). kms:GetPublicKey e
 * permitido ao operador; kms:Sign continua restrito a role de pagamento.
 */
import { GetPublicKeyCommand, KMSClient } from "@aws-sdk/client-kms";
import { publicKeyToAddress } from "viem/accounts";
import { saidas } from "./saidas.js";

const s = saidas();
const kms = new KMSClient({ region: "us-east-1" });
const pub = await kms.send(new GetPublicKeyCommand({ KeyId: s.BuyerKmsKeyId }));
const endereco = publicKeyToAddress(`0x${Buffer.from(pub.PublicKey!.slice(-65)).toString("hex")}`);
console.log(`Endereco do buyer: ${endereco}`);
console.log(`Saldo/historico: https://sepolia.basescan.org/address/${endereco}`);
console.log("Faucet: https://faucet.circle.com/ (USDC + Base Sepolia)");
