/** Regiões do seletor do Explorar. Para incluir outra cidade ou estado (ex.:
 * Belo Horizonte), acrescente uma entrada aqui: o seletor, o filtro da lista e
 * o enquadramento do mapa leem só esta lista.
 *
 * - `state`: sigla do estado (o fim do endereço, "…, MG").
 * - `cities`: municípios que pertencem à região. Sem a lista, a região é a
 *   padrão do estado (`stateDefault`) e recebe os municípios não listados.
 * - `bounds`: área enquadrada no mapa quando a região ainda não tem pontos. */
export interface ExploreRegionBounds {south:number;west:number;north:number;east:number}
export interface ExploreRegion {
  id:string;
  label:string;
  state:string;
  cities?:readonly string[];
  stateDefault?:boolean;
  bounds:ExploreRegionBounds;
}

export const EXPLORE_ALL_REGIONS_ID='all';
export const EXPLORE_ALL_REGIONS_LABEL='Todas as regiões';
/** Lugares do catálogo editorial sem sigla de estado no endereço são de SP. */
export const EXPLORE_CURATED_STATE='SP';
/** Nome por extenso aceito no fim do endereço ("…, São Paulo, Brasil"). */
export const EXPLORE_STATE_NAMES:Readonly<Record<string,string>>={SP:'São Paulo'};

export const EXPLORE_REGIONS:readonly ExploreRegion[]=[
  {id:'metropolitan',label:'Capital e Grande SP',state:'SP',
    bounds:{south:-24.06,west:-47.21,north:-23.18,east:-45.69},
    cities:['São Paulo','Arujá','Barueri','Biritiba Mirim','Caieiras','Cajamar',
      'Carapicuíba','Cotia','Diadema','Embu das Artes','Embu-Guaçu','Ferraz de Vasconcelos',
      'Francisco Morato','Franco da Rocha','Guararema','Guarulhos','Itapecerica da Serra','Itapevi',
      'Itaquaquecetuba','Jandira','Juquitiba','Mairiporã','Mauá','Mogi das Cruzes','Osasco',
      'Pirapora do Bom Jesus','Poá','Ribeirão Pires','Rio Grande da Serra','Salesópolis',
      'Santa Isabel','Santana de Parnaíba','Santo André','São Bernardo do Campo','São Caetano do Sul',
      'São Lourenço da Serra','Suzano','Taboão da Serra','Vargem Grande Paulista']},
  {id:'inland',label:'Interior de SP',state:'SP',stateDefault:true,
    bounds:{south:-25.31,west:-53.11,north:-19.78,east:-44.16}},
  {id:'coast',label:'Litoral de SP',state:'SP',
    bounds:{south:-25.32,west:-48.1,north:-23.35,east:-44.72},
    cities:['Santos','São Vicente','Guarujá','Praia Grande','Bertioga','Cubatão',
      'Mongaguá','Itanhaém','Peruíbe','Caraguatatuba','São Sebastião','Ilhabela','Ubatuba',
      'Iguape','Ilha Comprida','Cananéia']}
];
