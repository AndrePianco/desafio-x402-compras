import { Authenticator, translations } from "@aws-amplify/ui-react";
import { I18n } from "aws-amplify/utils";
import Painel from "./Painel";

I18n.putVocabularies(translations);
I18n.setLanguage("pt");

/** Login Cognito. `hideSignUp`: sem cadastro na tela; usuarios so por convite. */
export default function App() {
  return (
    <Authenticator hideSignUp components={{ Header: () => <h1 className="marca">Agente de Compras x402</h1> }}>
      {({ signOut, user }) => <Painel email={user?.signInDetails?.loginId ?? ""} aoSair={() => signOut?.()} />}
    </Authenticator>
  );
}
