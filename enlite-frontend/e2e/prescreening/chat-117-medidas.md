<!-- COPIA de specs/117-prescreening-chat-tela/referencia/medidas.md (repo da spec, fora do CI deste repo).
     Lida por chat-117-medidas.ts no teste "117 medidas" (CA-9). Mudou la, copie de novo para ca.
     Os ids da tabela de medidas sao a regua; os ids de "Desvios declarados" valem no lugar da linha original. -->

# Medidas do print de referencia (spec 117, T001)

Fonte: `talentum-chat.png`, 3020x1476, densidade 2 (px do print / 2 = px CSS). Linhas de varredura em coordenadas do
print (px reais da imagem, nao da tela exibida). Faixa de 6 linhas escuras no topo (y0-5) e a moldura do navegador,
nao entra nas medidas. So geometria e cor; nenhum texto de mensagem foi copiado.

| id | valor | unidade | método |
|---|---|---|---|
| header.height | 59 | px | coluna x=2000: branco y6-121 + filete #e5e5e5 y122-123 = 118 linhas / 2; 59 inclui o filete de 1px (58 + 1) |
| header.avatar.size | 38 | px | caixa do círculo (anel #e5e5e5 incluso) x102-177, y26-101 = 76 linhas / 2 |
| contextbar.height | 45.5 | px | coluna x=2000: branco y124-212 + filete y213-214 = 91 linhas / 2; inclui o filete de 1px; valor fracionário vem das 91 linhas (ímpar) |
| luz.radius | 13 | px | canto sup-esq do balão com borda de destaque (y541, x140): deslocamento do contorno 22/12/6/2 linhas a 0/4/10/16 linhas do topo; ajuste de círculo dá r=26 linhas (r=24 daria 10.7/4.5/1.4, r=28 daria 13.6/7/2.7); mesmo contorno no balão da pessoa |
| luz.paddingX | 10 | px | borda interna do balão x143 até a 1ª tinta x164 = 21 linhas, menos ~1 de bearing = 10 (e na hora: tinta termina x1055, borda interna x1077, 21 linhas). Estimado: bearing da fonte não isolável |
| luz.paddingY | 8 | px | ESTIMADO. Balão de 1 linha y337-432 = 96 linhas = 48px; entrelinha 20px (passo de 40 linhas entre linhas do balão de 2 linhas, y806 e y846); com métrica Poppins 14px/20px o topo da caixa de texto cai em y~354, ou seja 17 linhas abaixo da borda externa = filete 1px + 8px de padding no topo. Base: hora colada ao texto, padding inferior efetivo ~4px (hora termina y415, borda externa y432). Não isolável só por pixel (sem o arquivo da fonte); conferir no CA-9 pela ALTURA do balão (48px de 1 linha) |
| luz.bg | #ffffff | hex | pixel chapado x600, y339-430 (balão 1) |
| border.neutral.color | #e5e5e5 | hex | x600, y337-338 e y431-432 (balão 1), idem balão 2 |
| border.neutral.width | 1 | px | 2 linhas (y337-338) / 2 |
| border.open.color | #9992af | hex | x600, y541-542 e y635-636 (balão da pergunta ativa); equivale a #1d0c4d a ~44% sobre o fundo |
| border.open.width | 1 | px | 2 linhas (y541-542) / 2 |
| user.radius | 13 | px | canto sup-esq do balão da pessoa (y657, x2830): 21/12/6/2 linhas a 0/4/10/16 do topo; mesmo ajuste r=26 linhas |
| user.paddingX | 10 | px | esquerda: borda x2830 até 1ª tinta x2852 = 22 linhas (11px) menos bearing ~1; direita: tinta (ícone de check) termina x2934, borda externa x2957 = 23 linhas. Estimado: bearing da fonte |
| user.paddingY | 8 | px | ESTIMADO, mesmo método de luz.paddingY: topo do balão y657 até 1ª tinta do texto y683 = 26 linhas (balão da Luz: 25, mas ali há filete de 2 linhas). Balão de 1 linha da pessoa = y657-760 = 104 linhas = 52px (4px a mais que o da Luz porque a linha da hora tem o ícone de check, mais alto que o texto) |
| user.bg | #1d0c4d | hex | pixel chapado x2900, y657-760 |
| user.color | #fafafa | hex | pixel de tinta cheia do texto do balão (cor mais frequente de tinta, 56 px na amostra x2850-2870, y683-720) |
| time.fontSize | 11 | px | ESTIMADO: altura do algarismo da hora y401-415 = 15 linhas = 7.5px; relação com a altura de caixa-alta do texto (20 linhas = 14px, text-sm/20px) dá ~10.7px |
| time.color.luz | #737373 | hex | cor de tinta cheia da hora no balão da Luz (83 px na amostra x1009-1054, y401-415) |
| time.color.user | #c3becf | hex | cor de tinta cheia da hora no balão da pessoa (73 px na amostra x2850-2910, y722-745); = #fafafa a 75% sobre #1d0c4d |
| avatar.side.size | 32 | px | caixa do círculo x62-125, y365-428 = 64 linhas / 2 |
| avatar.side.gap | 8 | px | borda direita do avatar x125 (fim x126) até borda externa do balão ~x141.3 (linha y560: x141 #bab5c8 parcial, x142 #9992af pleno) = ~15.3 linhas / 2 |
| gap.sameGroup | 3 | px | coluna x=600: balão 1 termina y432, balão 2 começa y439 -> y433-438 de fundo = 6 linhas / 2 (idem balão 2 -> 3: y535-540) |
| gap.betweenGroups | 10 | px | coluna x=600 e x=2900: balão da Luz termina y636, balão da pessoa começa y657 = 20 linhas / 2 (idem y760->781 e y916->937, y1040->1061) |
| input.height | 44 | px | coluna x=1500: borda sup y1319-1320 até borda inf y1405-1406 = 88 linhas / 2 |
| input.radius | 22 | px | pílula (raio = metade da altura): linha y1319, reta começa em x~203, canto em x162 (41 linhas, contorno antialias fecha em 44) |
| input.borderWidth | 1 | px | 2 linhas (y1319-1320) / 2 |
| input.borderColor | #1d0c4d | hex | x1500, y1319-1320. ATENÇÃO: o print está com o campo em foco (cursor no campo); é a cor de borda em foco. A cor de repouso não aparece no print |
| button.diameter | 42 | px | botão do microfone x2874-2957, y1323-1406 = 84 linhas / 2; botão do clipe x62-145, y1323-1406 idem (fundo #f5f5f5, borda #e5e5e5, mic #1d0c4d) |
| page.bg | #fcfcfc | hex | coluna x=2000, y215-1288 (área da lista, entre a barra de contexto e o rodapé) |
| note.fontSize | 10 | px | ESTIMADO: altura de caixa-alta da nota y1436-1449 = 14 linhas = 7px; mesma relação (0.7 do tamanho) dá ~10px |
| note.color | #737373 | hex | cor de tinta cheia da nota (403 px na amostra x1160-1860, y1445-1470) |
| list.marginX | 31 | px | borda esquerda do avatar lateral x62 = 62 linhas / 2; borda direita do balão da pessoa x2957, sobra x2958-3019 = 62 linhas / 2 |

## Cores × tema

Tema lido: `/Users/gabrielstein-dev/projects/enlite/ebrain/repos/_worktrees/116-infra/enlite-frontend/tailwind.config.js` (Tailwind 3.4.1, `theme.extend.colors`, então a paleta padrão do Tailwind continua valendo). Não há CSS de variáveis de tema (`src/styles/index.css` e `login.css` sem `--*`). Nenhuma das cores abaixo aparece hoje como hex nem como classe `neutral-*` em `src/`.

| cor medida | token no tema |
|---|---|
| #ffffff | `white` (padrão do Tailwind) |
| #e5e5e5 | `neutral-200` (paleta padrão do Tailwind, não declarado no config; os `gray-*` do config NÃO servem: `gray-300` é #eeeeee) |
| #f5f5f5 | `neutral-100` (padrão do Tailwind); `gray-200` do config é #f7f7f7, não serve |
| #fafafa | `neutral-50` (padrão do Tailwind) |
| #737373 | `gray-800` (config) e `neutral-500` (padrão): iguais |
| #0a0a0a | `neutral-950` (padrão do Tailwind) |
| #fcfcfc | sem token (diferença: #fcfcfc × #fafafa, `neutral-50`; `background` do config é #fff9fc, rosado, não serve) |
| #1d0c4d | sem token (diferença: #1d0c4d × #180149, `primary`) |
| #9992af | sem token (diferença: #9992af × #a3a3a3, `neutral-400`, o mais próximo, sem o tom roxo; na prática é #1d0c4d a 44%) |
| #c3becf | sem token (diferença: #c3becf × #d4d4d4, `neutral-300`; na prática é #fafafa a 75% sobre #1d0c4d) |

Cores sem token (#fcfcfc, #1d0c4d, #9992af, #c3becf) viram token em `tailwind.config.js` (spec 9.3), nunca hex solto no componente.

## Desvios declarados (RF-11 vence DF-1)

A referência usa #737373 em dois textos; sobre branco dá 4,74:1 (sobre #fcfcfc, 4,62:1), abaixo do 7:1 do RF-11. Acessibilidade vence a cor exata. Token escolhido: `neutral-600` (#525252, padrão do Tailwind, já no tema), 7,81:1 sobre #ffffff e 7,62:1 sobre #fcfcfc. Era o token existente com razão >= 7 mais próximo; o cinza neutro mais claro que passa seria #575757 (7,23 / 7,04), mas não existe token e não foi criado.

| id | valor | motivo |
|---|---|---|
| time.color.luz | #525252 (`neutral-600`) | #737373 dá 4,74:1 sobre #ffffff e 4,62:1 sobre #fcfcfc; RF-11 exige >= 7:1 |
| note.color | #525252 (`neutral-600`) | idem |
