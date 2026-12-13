# Viagem a Bariloche, site do grupo

Site estático (GitHub Pages) com chat, rota e cenários, revezamento de motoristas,
checklist, roteiro com votos e a caixa do Claude. Ninguém precisa de conta: cada
pessoa escolhe um nome na primeira vez que participa.

Os dados ficam numa planilha Google, através de um Apps Script publicado como app da Web.
Não é um sistema de segurança: quem tem o link do site pode ler e escrever.

## Ligar o site (uma vez)

1. Na planilha do grupo: **Extensões > Apps Script**. Apague o código que aparecer, cole o
   conteúdo de `apps-script/Code.gs` e salve.
2. Na engrenagem (**Configurações do projeto**) > **Propriedades do script** >
   **Adicionar propriedade**: nome `ANTHROPIC_API_KEY`, valor = sua chave da API.
   Opcionais: `LIMITE_DIARIO` (padrão 60 perguntas por dia) e `HOSPEDAGEM`
   (endereço da casa, usado só pelo Claude e nunca mostrado no site).
3. No editor, escolha a função `setup` e clique em **Executar**. Autorize o acesso
   (se o Google avisar que o app não foi verificado: **Avançado > Acessar**).
4. **Implantar > Nova implantação > App da Web**. Executar como: **Eu**.
   Quem pode acessar: **Qualquer pessoa**. Copie o endereço que termina em `/exec`.
5. Cole esse endereço em `config.js`, entre as aspas de `window.API_URL`.

## Publicar no GitHub Pages

No repositório: **Settings > General > Change visibility > Public**, depois
**Settings > Pages > Deploy from a branch > main / (root)**.

## Abas da planilha

`chat`, `roteiro`, `votos`, `checklist`, `turnos`, `config` e `pessoas`. Cada linha guarda
o registro em JSON na coluna `dados` e um resumo legível na coluna `resumo`.
Para apagar uma mensagem ou um passeio, apague a linha.

A chave da API fica só nas Propriedades do script. Nunca coloque a chave no site
nem no `config.js`.
