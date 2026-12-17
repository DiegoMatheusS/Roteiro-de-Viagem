import test from 'node:test';
import assert from 'node:assert/strict';
import type {Place} from '../src/types/admin';
import {SAO_PAULO_EXPLORE_CATALOG as catalog} from '../src/catalogs/saoPauloExplore';
import {EXPLORE_CATALOG as fullCatalog} from '../src/catalogs/explore';
import {exploreArea,exploreDistanceKm,filterExplorePlaces,mergeExplorePlaces,normalizeExploreText} from '../src/services/explorePlaces';
import {GREATER_SP_INLAND_EXPLORE_CATALOG} from '../src/catalogs/greaterSpInlandExplore';
import {isPolicePlace} from '../src/services/placeIconKind';

const origin:[number,number]=[-23.551,-46.629];
const cities=['Santos','Atibaia','São Roque','Itu','Ilhabela','Campos do Jordão','Ubatuba',
  'Holambra','Serra Negra','Socorro','Boituva','Águas de Lindóia','Santo Antônio do Pinhal','Botucatu'];

test('all 80 requested destinations and the existing scenic road have real photos and source metadata',()=>{
  assert.equal(catalog.length,81);
  assert.equal(new Set(catalog.map(place=>place.id)).size,81);
  assert.deepEqual(catalog.filter(place=>place.kind==='city').map(place=>place.name),cities);
  for(const place of catalog){
    assert.ok(place.coords[0]>-25&&place.coords[0]<-21,place.name);
    assert.ok(place.coords[1]>-49&&place.coords[1]<-44,place.name);
    assert.ok(place.photo?.startsWith('https://'),place.name);
    assert.ok(place.photoPage?.startsWith('https://'),place.name);
    assert.ok(place.photoCredit&&place.sourceUrl&&place.coordinateSource,place.name);
    assert.doesNotMatch(place.photo!,/logo|\.svg(?:\?|$)/i,place.name);
    if(place.photoPage?.includes('commons.wikimedia.org')&&!place.photoCredit.includes('Public domain'))
      assert.ok(place.photoLicense?.startsWith('https://'),place.name);
  }
  assert.ok(catalog.some(place=>place.name==='Nubank Parque'&&place.aliases?.includes('Allianz Parque')));
  const santos=catalog.find(place=>place.name==='Santos')!;
  assert.ok(exploreDistanceKm(santos.coords,[-23.934,-46.328])<1,'Santos points to the urban centre');
});

test('browse the catalog without GPS and find distant cities by an accent-insensitive search',()=>{
  const all=mergeExplorePlaces([]);
  assert.equal(all.length,fullCatalog.length);
  assert.equal(filterExplorePlaces(all,'all','').length,fullCatalog.length,'no fixed twelve-result cap');
  assert.equal(filterExplorePlaces(all,'near','').length,fullCatalog.length,'GPS is required only to calculate a route');
  assert.equal(filterExplorePlaces(all,'cities','').length,44);
  assert.equal(filterExplorePlaces(all,'near','campos do jordao',origin)[0]?.name,'Campos do Jordão');
  assert.equal(filterExplorePlaces(all,'all','sao roque')[0]?.name,'São Roque');
  assert.equal(filterExplorePlaces(all,'all','catedral metropolitana')[0]?.name,'Catedral da Sé');
  assert.equal(filterExplorePlaces(all,'all','allianz')[0]?.name,'Nubank Parque');
  assert.equal(filterExplorePlaces(all,'all','lugar inexistente').length,0);
});

test('nearby radius and category filters do not hide cities from their own filter',()=>{
  const all=mergeExplorePlaces([],origin);
  const nearby=filterExplorePlaces(all,'near','',origin);
  assert.ok(nearby.length>20);
  assert.ok(nearby.every(place=>exploreDistanceKm(origin,place.coords)<=120));
  assert.ok(!nearby.some(place=>place.name==='Campos do Jordão'));
  assert.equal(filterExplorePlaces(all,'cities','',origin).length,44);
  const culture=filterExplorePlaces(all,'culture','');
  assert.ok(culture.some(place=>place.name==='Pinacoteca de São Paulo'));
  assert.ok(!culture.some(place=>place.name==='Parque Ibirapuera'));
  const roads=filterExplorePlaces(all,'road','');
  assert.ok(roads.some(place=>place.name==='Estrada dos Romeiros'));
  assert.ok(!roads.some(place=>place.name==='Farol Santander'));
  assert.ok(filterExplorePlaces(all,'nature','').some(place=>place.name==='Parque Estadual da Cantareira'));
});

test('imported duplicates retain curated photos; inactive, invalid and unrelated places stay out',()=>{
  const base:Place={id:'osm:1',name:'ALLIANZ PARQUE',kind:'attraction',lat:-23.5276,lng:-46.6785,
    address:'São Paulo, SP',sourceUrl:'https://www.openstreetmap.org/node/1',
    description:'',website:'',phone:'',active:true};
  const imported=[base,{...base,id:'osm:2',name:'Mirante de teste',lat:-23.6,lng:-46.6},
    {...base,id:'osm:3',name:'Desativado',active:false},
    {...base,id:'osm:4',name:'Inválido',lat:NaN},
    {...base,id:'osm:5',name:'Posto',kind:'fuel' as const},
    {...base,id:'osm:6',lat:-22,lng:-45}];
  const merged=mergeExplorePlaces(imported,origin);
  assert.equal(merged.length,fullCatalog.length+2);
  assert.equal(merged.some(place=>place.id==='osm:1'),false);
  assert.ok(merged.find(place=>place.name==='Nubank Parque')?.photo);
  assert.ok(merged.some(place=>place.id==='osm:2'));
  assert.ok(merged.some(place=>place.id==='osm:6'),'same name in a different city is retained');
  assert.ok(!merged.some(place=>['osm:3','osm:4','osm:5'].includes(place.id)));
  const distances=merged.map(place=>exploreDistanceKm(origin,place.coords));
  assert.deepEqual(distances,[...distances].sort((a,b)=>a-b));
  assert.equal(catalog[0].name,'Parque Ibirapuera','sorting does not mutate the catalog');
});
test('Explore includes registered businesses with their real category and a dedicated filter',()=>{
  const place:Place={id:'business',name:'Café da praça',kind:'cafe',lat:-23.5,lng:-46.6,address:'São Paulo, SP',sourceUrl:'',description:'',website:'',phone:'',active:true};
  const result=mergeExplorePlaces([place],undefined,[]);
  assert.equal(result[0].category,'Café');assert.equal(result[0].photo,undefined);
  assert.equal(filterExplorePlaces(result,'businesses','').length,1);
  assert.equal(filterExplorePlaces(result,'nature','').length,0);
});
test('Explore vacation and day-trip filters work with registrations in different states', () => {
  const vacation: Place = {id:'minas',name:'São Tomé das Letras',kind:'city',lat:-21.72,lng:-44.98,
    address:'São Tomé das Letras, MG',sourceUrl:'',description:'',website:'',phone:'',active:true,tourismPurpose:'vacation'};
  const dayTrip: Place = {...vacation,id:'bahia',name:'Passeio na Bahia',address:'Salvador, BA',kind:'park',tourismPurpose:'day_trip'};
  const places = mergeExplorePlaces([vacation, dayTrip], origin, []);
  assert.deepEqual(filterExplorePlaces(places, 'vacation', '').map(place => place.id), ['minas']);
  assert.deepEqual(filterExplorePlaces(places, 'day_trip', '').map(place => place.id), ['bahia']);
  assert.equal(filterExplorePlaces(places, 'vacation', 'sao thome das letras', origin).length, 1);
  assert.equal(filterExplorePlaces(places, 'vacation', '', origin, 'inland').length, 0);
});

test('statewide outdoor discovery reaches the coast and the west, with separate water and park filters',()=>{
  const all=mergeExplorePlaces([],origin);
  const inland=filterExplorePlaces(all,'all','',origin,'inland');
  assert.ok(inland.some(place=>place.city==='Teodoro Sampaio'));
  assert.ok(inland.some(place=>place.city==='São José do Rio Preto'));
  assert.ok(inland.some(place=>place.city==='Bauru'));
  assert.ok(!inland.some(place=>place.city==='São Paulo'));
  const coast=filterExplorePlaces(all,'all','',origin,'coast');
  assert.ok(coast.some(place=>place.name==='Ilhabela'));
  assert.ok(coast.some(place=>place.name==='Rodovia Rio–Santos'));
  assert.ok(coast.every(place=>['Santos','Ilhabela','Ubatuba','São Sebastião','Caraguatatuba','Cubatão','Bertioga','Iguape','Cananéia'].includes(place.city)));
  assert.ok(filterExplorePlaces(all,'waterfalls','').some(place=>place.name==='Cachoeira dos Pretos'));
  assert.ok(filterExplorePlaces(all,'waterfalls','').some(place=>place.name==='Cachoeira do Meu Deus'));
  assert.ok(filterExplorePlaces(all,'lakes','').some(place=>place.name==='Lago do Taboão'));
  assert.ok(filterExplorePlaces(all,'parks','').some(place=>place.name==='Parque Estadual do Juquery'));
  for(const place of fullCatalog){
    assert.ok(place.coords[0]>-25.5&&place.coords[0]<-19.7,place.name);
    assert.ok(place.coords[1]>-53.2&&place.coords[1]<-44,place.name);
    assert.ok(place.photo?.startsWith('https://')&&place.photoPage&&place.photoCredit,place.name);
    assert.ok(place.sourceUrl&&place.coordinateSource,place.name);
    assert.doesNotMatch(place.photo!,/logo|\.svg(?:\?|$)/i,place.name);
  }
});

test('requested scenic roads appear once, including alternate names already catalogued',()=>{
  const roads=filterExplorePlaces(mergeExplorePlaces([]),'road','');
  const queries=['SP-312','Serra da Macaca','Gomeral','Serra de São Pedro','SP-123',
    'SP-125','SP-099','SP-160','SP-150','Mogi Bertioga','Estrada do Vinho',
    'Estrada das Cabras','Rota das Cavernas','Casemiro Teixeira'];
  for(const query of queries)assert.equal(filterExplorePlaces(roads,'road',query).length,1,query);
  assert.equal(new Set(fullCatalog.map(place=>place.id)).size,fullCatalog.length);
  assert.equal(filterExplorePlaces(roads,'road','Serra da Macaca')[0].id,'sp-estrada-parque-carlos-botelho');
  assert.equal(filterExplorePlaces(roads,'road','SP-312')[0].id,'sp-estrada-dos-romeiros');
});

test('locates the Mantiqueira, coast and Cuesta destinations by their travel names',()=>{
  const places=mergeExplorePlaces([]);
  const matches=(query:string,filter:Parameters<typeof filterExplorePlaces>[1]='all')=>
    filterExplorePlaces(places,filter,query).map(place=>place.id);
  assert.deepEqual(matches('SP 042','road'),['sp-estrada-campos-sao-bento']);
  assert.deepEqual(matches('Pedra do Bau','parks'),['sp-pedra-do-bau']);
  assert.deepEqual(matches('Estrada Velha de Santos','parks'),['sp-caminhos-do-mar']);
  assert.deepEqual(matches('Estrada Velha de Santos','road'),[]);
  assert.deepEqual(matches('Pico Agudo','nature'),['sp-pico-agudo']);
  assert.deepEqual(matches('Rio Santos','road'),['sp-rodovia-riosantos','sp-rio-santos-ubatuba-sao-sebastiao']);
  assert.deepEqual(matches('Rio Santos Ubatuba Sao Sebastiao','road'),['sp-rio-santos-ubatuba-sao-sebastiao']);
  assert.deepEqual(matches('Maresias Boicucanga','nature'),['sp-trilha-praia-brava-boicucanga']);
  assert.deepEqual(matches('Iguape Cananeia'),['sp-mirante-do-cristo-iguape','sp-centro-historico-cananeia']);
  assert.deepEqual(matches('Pedra Bela Vista','nature'),['sp-pedra-bela-vista-socorro']);
  assert.deepEqual(matches('Mirante das Tres Pedras','nature'),['sp-mirante-pedra-do-indio-botucatu']);
  assert.deepEqual(matches('Cunha Paraty','road'),['sp-estrada-cunhaparaty']);
  assert.deepEqual(matches('Parque dos Saltos'),['sp-parque-dos-saltos']);
});

test('racetracks have their own filter and Anhembi is found under its official name without GPS',()=>{
  const all=mergeExplorePlaces([]);
  const tracks=filterExplorePlaces(all,'racetracks','');
  assert.deepEqual(tracks.map(place=>place.city),['São Paulo','Mogi Guaçu','Indaiatuba','Piracicaba']);
  assert.equal(filterExplorePlaces(all,'racetracks','José Carlos Pace')[0]?.name,'Autódromo de Interlagos');
  assert.equal(filterExplorePlaces(all,'racetracks','Velo Città')[0]?.name,'Autódromo Velocitta');
  assert.equal(filterExplorePlaces(all,'culture','Grande Otelo')[0]?.name,'Sambódromo do Anhembi');
  const interlagos=tracks[0];
  const imported:Place={id:'osm:interlagos',name:'Autódromo José Carlos Pace',kind:'attraction',
    lat:interlagos.coords[0],lng:interlagos.coords[1],address:interlagos.address,
    sourceUrl:interlagos.coordinateSource!,description:'',website:'',phone:'',active:true};
  assert.equal(mergeExplorePlaces([imported]).length,fullCatalog.length,'official and popular names do not duplicate a venue');
});

test('police stations stay out of Explorar: list, count, search and the Estabelecimentos chip',()=>{
  const base:Place={id:'prf',name:'Polícia Rodoviária Federal',kind:'police',lat:-23.5,lng:-46.6,
    address:'Rodovia Presidente Dutra, Guarulhos, SP',sourceUrl:'',description:'',website:'',phone:'',active:true};
  const byName:Place={...base,id:'dp',name:'1º Distrito Policial',kind:'other'};
  const cafe:Place={...base,id:'cafe',name:'Café da praça',kind:'cafe'};
  const places=mergeExplorePlaces([base,byName,cafe],origin,[]);
  assert.deepEqual(places.map(place=>place.id),['cafe']);
  assert.equal(filterExplorePlaces(places,'businesses','').length,1);
  assert.equal(filterExplorePlaces(places,'all','policia').length,0);
  assert.ok(isPolicePlace(base)&&isPolicePlace(byName)&&!isPolicePlace(cafe));
});

test('Grande SP and the interior have curated places beyond the capital, without duplicates',()=>{
  const all=mergeExplorePlaces([]);
  const metro=filterExplorePlaces(all,'all','',undefined,'metropolitan');
  const inland=filterExplorePlaces(all,'all','',undefined,'inland');
  assert.ok(new Set(metro.map(place=>place.city)).size>=10,'Grande SP goes beyond the capital');
  assert.ok(inland.length>=80);
  for(const name of ['Embu das Artes','Vila de Paranapiacaba','Represa Billings','Santana de Parnaíba'])
    assert.ok(metro.some(place=>place.name===name),name);
  for(const name of ['Santuário Nacional de Aparecida','São Luiz do Paraitinga','Bosque dos Jequitibás','Serra do Japi','Cachoeira de Emas'])
    assert.ok(inland.some(place=>place.name===name),name);
  assert.equal(new Set(fullCatalog.map(place=>place.id)).size,fullCatalog.length,'unique ids');
  // Scenic roads list the towns they cross as aliases; those are not duplicates.
  const names=fullCatalog.filter(place=>place.kind!=='scenic_road').flatMap(place=>[place.name,...(place.aliases||[])].map(normalizeExploreText));
  assert.equal(new Set(fullCatalog.map(place=>normalizeExploreText(place.name))).size,fullCatalog.length,'unique names');
  for(const place of GREATER_SP_INLAND_EXPLORE_CATALOG){
    assert.ok(place.curated&&place.photo?.startsWith('https://upload.wikimedia.org/'),place.name);
    assert.ok(exploreArea(place),place.name);
    assert.equal(names.filter(name=>name===normalizeExploreText(place.name)).length,1,place.name);
  }
});
