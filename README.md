# Análise de Xadrez Grátis

Site estático de análise de xadrez em português: monte uma posição, clique em **Melhor lance** e veja a avaliação, as 3 melhores linhas e uma seta no tabuleiro. Também analisa partidas em PGN (classifica erros) e suporta Giveaway/Antichess, Atomic, King of the Hill, Três xeques, Racing Kings e Horde.

Tudo roda no navegador (Stockfish multi-variante em WebAssembly, uma thread, dentro de um Web Worker). Não há servidor nem build.

## Rodar localmente

```
npx serve site
# ou
python -m http.server -d site 8000
```

Abra o endereço mostrado. Não abra o `index.html` direto do disco: módulos ES e Web Workers exigem HTTP.

## Publicar no GitHub Pages

1. Crie um repositório e envie o **conteúdo** da pasta `site/` (incluindo `.nojekyll`).
2. Em *Settings > Pages*, escolha a branch e a pasta raiz (`/`).
3. O site fica em `https://SEU-USUARIO.github.io/SEU-REPO/`. Todos os caminhos são relativos.

## Créditos e licença

- Motor: [stockfish.js 10.0.2](https://github.com/lichess-org/stockfish.js) (Stockfish multi-variante), GPLv3.
- Regras, SAN e PGN: [chessops](https://github.com/niklasf/chessops), GPL-3.0 (empacotado em `vendor/chessops.js`).
- Peças: símbolos Unicode.
- Como o projeto distribui código GPLv3, ele é distribuído sob a GPLv3 (ver `LICENSE`).
