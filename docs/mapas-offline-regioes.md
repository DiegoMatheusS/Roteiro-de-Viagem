# Mapas offline por região — estrutura inicial

## Estado desta etapa

O Rolê agora dispõe de um modelo de regiões e de uma camada de persistência IndexedDB para tiles **fornecidos por uma fonte com direito de armazenamento offline**. O app possui agora, em **Perfil → Privacidade → Mapas por região**, importação experimental de pacotes raster JSON locais, listagem de espaço ocupado e exclusão. Pacotes completos agora podem ser **selecionados e exibidos no MapLibre sem internet**, a partir do menu de camadas do mapa. **Não** inclui download direto de regiões, suporte a MBTiles/ZIP nem cálculo de trajetos ou recálculo de rotas sem internet.

Os arquivos `src/services/offlineMapRegions.ts` e `src/services/offlineMapStorage.ts` oferecem:

- Definir regiões por limites geográficos, zoom, origem e atribuição obrigatória.
- Validar se a origem declara autorização específica para armazenamento offline.
- Limitar cada região a 3.000 tiles e 50 MB de dados e cada aparelho a quatro regiões.
- Armazenar imagem PNG/JPEG/WEBP por zoom, x, y, com contagem e bytes atualizados atomicamente no IndexedDB.
- Ler tiles sem internet quando efetivamente gravados, verificar se um pacote está completo e excluir uma região liberando espaço.
- Rejeitar imagem de erro HTML, tile fora dos limites, zoom fora do pacote ou região sem permissão.
- Nenhuma requisição externa é feita pelos serviços; não ocorre varredura de área, prefetch ou alteração de provedores atuais.

## Mapa da rota sem internet (dez/2026)

Na navegação do app Android, o botão **Salvar mapa da rota** (aviso no início da navegação e em *Detalhes do trajeto*) guarda no aparelho o mapa de ruas do OpenFreeMap ao longo da rota. Se o sinal cair, ou o app abrir sem internet, o mapa da rota continua aparecendo.

- `src/services/routeMapTiles.ts`: tiles até o zoom 14 num corredor de ~600 m em volta da rota, em ordem do início ao fim, com os tiles de zoom menor antes de cada tile.
- `src/services/routeMapCache.ts`: protocolo `ruavo-ofm://` no MapLibre. Tiles salvos são lidos do aparelho primeiro (sem gastar dados); estilo, sprites e fontes vêm da rede, com a cópia salva como reserva. Tiles são guardados sem a versão do dado na URL, então um mapa salvo continua servindo quando o OpenFreeMap publica uma versão nova.
- `src/services/routeMapStore.ts`: IndexedDB `ruavo-route-maps-v1`. Até 4 rotas salvas, apagadas após 30 dias; tiles em comum entre rotas não são baixados de novo.
- Cada toque é um download iniciado pelo usuário, com no máximo 3.000 tiles, 50 MB e 4 requisições em paralelo. Rotas mais longas são salvas em trechos ("Salvar próximo trecho"). O Android envia o `User-Agent` `RUAVO-Android` (`capacitor.config.ts`). Por isso o download é só no app Android e nunca automático.
- Sem um pacote salvo, nada muda: o mapa segue carregando da internet normalmente.

## Restrições reais de provedores

A política de `tile.openstreetmap.org` proíbe download em massa e uso offline; o app **não** deve usar essa origem para salvar regiões.

A política de OpenFreeMap, em 22/10/2026, permite downloads offline por área com até **3.000 tiles ou 50 MB**, no máximo **quatro requisições em paralelo** e `User-Agent` identificável. O suporte presente no código adota esses limites como valores conservadores, mas **não** inicia download: antes disso, o cliente Android precisará enviar corretamente o identificador e o fluxo de download deverá obedecer ao contrato específico do provedor. Navegadores não permitem definir livremente o cabeçalho `User-Agent` em uma chamada `fetch` comum.

Consultar políticas atualizadas antes de ativar:
- https://openfreemap.org/tos/
- https://operations.osmfoundation.org/policies/tiles/

Não estender permissões do OpenFreeMap automaticamente aos provedores de **satélite (Esri)** ou **relevo (OpenTopoMap)**. Cada um exige autorização independente.

## Exibição local no MapLibre

Depois de importar um pacote completo em **Perfil → Privacidade → Mapas por região**, abra o mapa e toque em **Camadas → Mapas armazenados**. Escolha uma região para visualizar os tiles locais. No modo de navegação, o botão **Mapas locais** permite alternar entre a região e o mapa online. A escolha é mantida neste aparelho.

O renderizador registra o protocolo `role-offline://`, cujas leituras vêm exclusivamente do IndexedDB; não há fallback silencioso para provedores externos quando um tile local falta. A atribuição declarada no pacote é preservada. O mapa avisa se o GPS está fora da área da região armazenada; fora da cobertura ou de seus níveis de zoom, partes do mapa podem ficar vazias. Se a região for removida, a preferência local é desativada.

**Limites:** a base raster pode ser visualizada sem internet quando já estiver instalada e o aplicativo Android estiver aberto/disponível; o modo web só inicia sem conexão se os arquivos do próprio site tiverem sido disponibilizados por outro mecanismo. Ícones, posições previamente conhecidas e o traçado já existente podem continuar na tela, mas novas rotas, desvio com recálculo, dados de trânsito, clima, busca de locais e sincronização de comboios continuam dependendo dos respectivos serviços online.

## Recálculo de rotas com ruas locais (etapa experimental)

O Rolê pode recalcular uma viagem em andamento **quando a API rodoviária falhar ou a internet estiver desconectada**, desde que o usuário tenha importado **dois conjuntos separados de dados para a mesma região**: um mapa raster local e um grafo de ruas com licença que autorize uso offline. Imagens de mapa não fornecem geometria ou conectividade rodoviária.

Para importar, abra **Perfil → Privacidade → Mapas por região**. Primeiro importe o mapa raster e depois selecione o arquivo JSON `role-road-graph-v1` na seção "Rede de ruas para recálculo offline". Cada aresta tem direção explícita. A rede deve ser preparada por um provedor de dados confiável que já respeite mão única, vias permitidas e restrições de conversão por meio da conectividade do grafo; o aplicativo **não** interpreta placas nem infere essas restrições por conta própria.

Exemplo mínimo ilustrativo (coordenadas [latitude, longitude]; **não corresponde a dados de uma rua verdadeira**):

```json
{
  "format":"role-road-graph-v1",
  "regionId":"regiao-exemplo",
  "sourceId":"rede-autorizada",
  "attribution":"© Fornecedor autorizado de ruas",
  "offlinePermissionConfirmed":true,
  "nodes":[
    {"id":"a","coords":[-23.5500,-46.6330]},
    {"id":"b","coords":[-23.5500,-46.6325]},
    {"id":"c","coords":[-23.5495,-46.6325]}
  ],
  "edges":[
    {"from":"a","to":"b","path":[[-23.5500,-46.6330],[-23.5500,-46.6325]],"speedKmh":30},
    {"from":"b","to":"c","path":[[-23.5500,-46.6325],[-23.5495,-46.6325]],"speedKmh":30}
  ]
}
```

Este exemplo não deve ser importado como rede viária de produção: o sistema não verifica se as ruas declaradas realmente existem. **O fornecedor tem de usar dados reais e licenciados** e ajustar o grafo para curvas, direções, acesso por tipo de veículo e conversões legais. O campo `regionId` tem de ser idêntico ao do mapa raster já salvo. A importação limita arquivos a 8 MB, 4.000 nós e 12.000 arestas.

Quando o motorista desvia e o GPS confirma o desvio, o Rolê primeiro tenta o roteamento online. Se estiver sem rede ou o serviço falhar, verifica o grafo local. Um algoritmo de menor tempo percorre somente as **arestas dirigidas efetivamente cadastradas**, rejeita pontos a mais de 75 metros da rede e rejeita componentes desconectados. Paradas obrigatórias restantes são calculadas na ordem; se alguma não for atendida, a rota original permanece. O tempo é uma **estimativa calculada das velocidades importadas**, sem trânsito ao vivo.

Por segurança, o resultado offline oferece a **linha do trajeto**, mas **não** gera instruções de conversão automáticas: o formato v1 ainda não contém um modelo completo de manobras/restrições. Na tela de navegação aparece um aviso explícito para seguir a sinalização e não manusear o aparelho durante a condução. Falha de GPS ou falta de grafo mantém a rota anterior, sem linhas retas inventadas.

Não inclui planejamento offline de uma viagem nova, download automático de ruas, orientação por voz offline ou a cobertura de todas as cidades. A funcionalidade só atende regiões efetivamente instaladas e compatíveis. A base online continua sendo a opção preferencial.

## Iniciar uma viagem nova a partir da rede de ruas local

Com uma rede viária licenciada instalada, a tela **Mapa → destino já localizado → Mostrar rotas** pode agora calcular uma rota **sem rede** do GPS até as coordenadas conhecidas desse destino. O roteador consulta o mesmo grafo direcionado usado no recálculo e apresenta a opção como **Trajeto offline · ruas locais**. Quando o servidor de rotas está disponível, ele continua sendo usado primeiro.

O modo local requer que as coordenadas da origem e do destino estejam cobertas pela **mesma** rede importada, próximas de nós viários (até 75 m) e ligadas por arestas direcionadas. Não gera alternativas turísticas, estradas inventadas ou um trecho em linha reta quando falta cobertura. A busca de um **nome de endereço novo**, sem rede, ainda não está disponível; é necessário um destino já identificado com coordenadas.

A viagem criada pelo motor local recebe `routingSource: 'offline-graph'` — nunca é rotulada falsamente como OSRM. Os preços de pedágio e o trânsito não são verificados; o tempo segue as velocidades declaradas no pacote. O mapa apresenta o traçado para acompanhamento, mas os avisos de curva e a orientação por voz são desativados enquanto o trajeto for de uma fonte que não oferece manobras confiáveis. O cálculo offline é experimental e deve ser testado em Android físico antes de ser usado como navegação principal.

## Integração a realizar

### Formato de pacote já importável

Use um arquivo JSON local de até **70 MB codificados**, com a estrutura:

```json
{
  "format": "role-raster-region-v1",
  "region": {
    "id": "mapa-autorizado-01",
    "name": "Centro da cidade",
    "bounds": {"south": -23.56, "west": -46.65, "north": -23.54, "east": -46.63},
    "minZoom": 12,
    "maxZoom": 12,
    "sourceId": "provedor-com-direitos-offline",
    "attribution": "© Provedor de mapas autorizado",
    "offlinePermissionConfirmed": true
  },
  "tiles": [
    {"z": 12, "x": 1517, "y": 2327, "mime": "image/png", "dataBase64": "CONTEUDO_BASE64"}
  ]
}
```

O exemplo é apenas **esquemático**, não um pacote utilizável: os valores x/y devem corresponder à grade Slippy Map/XYZ e devem estar presentes **todos os tiles contados para a área e os níveis de zoom definidos**. Cada imagem deve corresponder ao MIME anunciado, ter até 1 MB e ser obtida de provedor que autorize sua distribuição e armazenamento offline.

O importador valida a cobertura/quantidade de tiles, verifica duplicações, formatos e atribuição antes de criar a região; registra os tiles localmente e tenta apagar a região em caso de falha. Se a limpeza falhar, o usuário verá instruções para remover o pacote incompleto nas configurações. Pacotes locais são salvos **no próprio aparelho**, sem envio à Railway. Esta etapa não inclui criptografia nem armazenamento de dados sensíveis.

### Próximas etapas

1. Verificar a leitura e o desempenho real da base local no Android físico, inclusive reinstalação/reabertura do app e troca entre regiões.
2. Disponibilizar pacotes em formato apropriado para distribuição (por exemplo, ZIP/MBTiles) somente quando licenças e parser seguro estiverem definidos.
3. Definir provedor/licença para download de áreas, identificação e limites do cliente Android e cancelamento/progresso.
4. Evoluir o grafo v1 com restrições de veículo, manobras e a busca de destinos sem internet; validar a qualidade e cobertura dos dados em navegação física. O recálculo e o planejamento básico por coordenadas já estão implementados.

O backend Railway não é necessário para a estrutura local implementada aqui.
