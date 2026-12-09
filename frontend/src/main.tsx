import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { carregarConfig } from "./config";
import "@aws-amplify/ui-react/styles.css";
import "./styles.css";

const raiz = createRoot(document.getElementById("root")!);
carregarConfig()
  .then(async () => {
    const { default: App } = await import("./App");
    raiz.render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
  })
  .catch((e) => raiz.render(<p className="erro">Configuração ausente: {String(e)}</p>));
