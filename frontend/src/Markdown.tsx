import { Fragment, type ReactNode } from "react";

/**
 * Markdown minimo para a resposta do agente (titulos, listas, tabelas, negrito,
 * codigo). Gera elementos React, nunca HTML cru: o texto vem do modelo e nao
 * passa por innerHTML.
 */
export default function Markdown({ texto }: { texto: string }) {
  const linhas = texto.replace(/\r/g, "").split("\n");
  const blocos: ReactNode[] = [];
  let i = 0;
  while (i < linhas.length) {
    const l = linhas[i];
    if (!l.trim()) {
      i++;
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(l)) {
      const grupo: string[] = [];
      while (i < linhas.length && /^\s*\|.*\|\s*$/.test(linhas[i])) grupo.push(linhas[i++]);
      blocos.push(<Tabela key={blocos.length} linhas={grupo} />);
      continue;
    }
    const titulo = /^(#{1,4})\s+(.*)$/.exec(l);
    if (titulo) {
      blocos.push(
        <p key={blocos.length} className="md-titulo">
          {inline(titulo[2])}
        </p>,
      );
      i++;
      continue;
    }
    if (/^\s*([-*]|\d+\.)\s+/.test(l)) {
      const itens: string[] = [];
      while (i < linhas.length && /^\s*([-*]|\d+\.)\s+/.test(linhas[i])) itens.push(linhas[i++].replace(/^\s*([-*]|\d+\.)\s+/, ""));
      blocos.push(
        <ul key={blocos.length}>
          {itens.map((x, k) => (
            <li key={k}>{inline(x)}</li>
          ))}
        </ul>,
      );
      continue;
    }
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(l)) {
      i++;
      continue;
    }
    const par: string[] = [];
    while (i < linhas.length && linhas[i].trim() && !/^\s*(\||#|[-*]\s|\d+\.\s)/.test(linhas[i])) par.push(linhas[i++]);
    if (!par.length) par.push(linhas[i++]);
    blocos.push(<p key={blocos.length}>{inline(par.join(" "))}</p>);
  }
  return <div className="md">{blocos}</div>;
}

function Tabela({ linhas }: { linhas: string[] }) {
  const celulas = (l: string) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
  const corpo = linhas.filter((l) => !/^\s*\|[\s:|-]+\|\s*$/.test(l));
  const [cab, ...resto] = corpo.map(celulas);
  return (
    <div className="md-tabela">
      <table>
        <thead>
          <tr>{cab?.map((c, k) => <th key={k}>{inline(c)}</th>)}</tr>
        </thead>
        <tbody>
          {resto.map((r, k) => (
            <tr key={k}>
              {r.map((c, j) => (
                <td key={j}>{inline(c)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function inline(s: string): ReactNode {
  const partes = s.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return partes.map((p, k) => {
    if (p.startsWith("**") && p.endsWith("**")) return <strong key={k}>{p.slice(2, -2)}</strong>;
    if (p.startsWith("`") && p.endsWith("`")) return <code key={k}>{p.slice(1, -1)}</code>;
    return <Fragment key={k}>{p}</Fragment>;
  });
}
