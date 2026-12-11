// Copia frontend/dist para o pacote da Lambda do site (chamado no afterBundling).
// Sem dist (ex.: synth no CI sem build), nao copia nada: a Lambda responde 503.
const fs = require("node:fs");
const [, , origem, destino] = process.argv;
if (fs.existsSync(origem)) fs.cpSync(origem, destino, { recursive: true });
